#import <React/RCTEventEmitter.h>
#import <React/RCTBridgeModule.h>
#import <ifaddrs.h>
#import <arpa/inet.h>
#import <sys/socket.h>
#import <netinet/in.h>
#import <netinet/tcp.h>
#import <unistd.h>
#import <fcntl.h>
#import <poll.h>
#import <math.h>
#import <string.h>
#import <stdlib.h>
#import <errno.h>

static BOOL privateIP(NSString *ip) {
  if (!ip) return NO;
  struct in_addr address;
  if (inet_pton(AF_INET, ip.UTF8String, &address) != 1) return NO;
  uint32_t n = ntohl(address.s_addr);
  return (n >> 24) == 10 || (n >> 24) == 127 || (n >> 16) == 0xc0a8 || (n >> 20) == 0xac1;
}
static int newSocket(void) {
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  int yes = 1; setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, sizeof(yes));
  struct timeval timeout = {180, 0}; setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
  timeout.tv_sec = 10; setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
  return fd;
}
static void writeBytes(int fd, NSData *data) {
  size_t offset = 0;
  while (offset < data.length) {
    ssize_t n = send(fd, (const char *)data.bytes + offset, data.length - offset, 0);
    if (n <= 0) @throw [NSException exceptionWithName:@"LAN" reason:@"Socket write failed" userInfo:nil];
    offset += n;
  }
}
static NSString *readLine(int fd) {
  NSMutableData *data = [NSMutableData new];
  char c;
  while (YES) {
    if (recv(fd, &c, 1, 0) != 1 || data.length >= 8192) @throw [NSException exceptionWithName:@"LAN" reason:@"Invalid HTTP header" userInfo:nil];
    if (c == '\n') break;
    if (c != '\r') [data appendBytes:&c length:1];
  }
  NSString *s = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
  if (!s) @throw [NSException exceptionWithName:@"LAN" reason:@"Invalid HTTP encoding" userInfo:nil];
  return s;
}
static NSDictionary *readHTTP(int fd) {
  NSString *first = readLine(fd); NSMutableDictionary *headers = [NSMutableDictionary new];
  NSUInteger size = first.length;
  while (YES) {
    NSString *line = readLine(fd); size += line.length;
    if (size >= 16384) @throw [NSException exceptionWithName:@"LAN" reason:@"Headers too large" userInfo:nil];
    if (!line.length) break;
    NSRange colon = [line rangeOfString:@":"];
    if (colon.location == NSNotFound) @throw [NSException exceptionWithName:@"LAN" reason:@"Invalid header" userInfo:nil];
    NSString *key = [[line substringToIndex:colon.location] lowercaseString];
    if (headers[key]) @throw [NSException exceptionWithName:@"LAN" reason:@"Duplicate header" userInfo:nil];
    headers[key] = [[line substringFromIndex:colon.location + 1] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
  }
  NSString *length = headers[@"content-length"] ?: @"0";
  NSScanner *scanner = [NSScanner scannerWithString:length]; long long count;
  if (headers[@"transfer-encoding"] || ![scanner scanLongLong:&count] || !scanner.isAtEnd || count < 0 || count > 1048576)
    @throw [NSException exceptionWithName:@"LAN" reason:@"Unsupported body length" userInfo:nil];
  NSMutableData *body = [NSMutableData dataWithLength:(NSUInteger)count]; size_t offset = 0;
  while (offset < body.length) {
    ssize_t n = recv(fd, (char *)body.mutableBytes + offset, body.length - offset, 0);
    if (n <= 0) @throw [NSException exceptionWithName:@"LAN" reason:@"Incomplete HTTP body" userInfo:nil];
    offset += n;
  }
  NSString *text = [[NSString alloc] initWithData:body encoding:NSUTF8StringEncoding];
  if (!text) @throw [NSException exceptionWithName:@"LAN" reason:@"Invalid body encoding" userInfo:nil];
  return @{ @"first":first, @"headers":headers, @"body":text };
}
static BOOL keepAlive(NSDictionary *http) { return [[http[@"headers"][@"connection"] lowercaseString] isEqual:@"keep-alive"]; }
static void reply(int fd, NSInteger status, NSString *body, BOOL keep) {
  NSData *bytes = [body dataUsingEncoding:NSUTF8StringEncoding];
  NSString *header = [NSString stringWithFormat:@"HTTP/1.1 %ld Response\r\nContent-Type: application/json\r\nContent-Length: %lu\r\nConnection: %@\r\n\r\n", (long)status, (unsigned long)bytes.length, keep ? @"keep-alive" : @"close"];
  NSMutableData *message = [[header dataUsingEncoding:NSUTF8StringEncoding] mutableCopy]; [message appendData:bytes];
  writeBytes(fd, message);
}
@interface LanHttp : RCTEventEmitter <RCTBridgeModule>
@end
@implementation LanHttp {
  int _listener;
  NSString *_key;
  NSMutableDictionary<NSString *, NSNumber *> *_peers;
  NSMutableDictionary<NSString *, NSNumber *> *_clients;
  NSMutableSet<NSString *> *_cancelledClients;
  NSMutableSet<NSString *> *_reusedClients;
  // Accepted sockets by connection ID. Only the worker serving a connection closes it.
  NSMutableDictionary<NSString *, NSNumber *> *_connections;
  NSMutableSet<NSString *> *_readingConnections;
  // Requests whose answer is being written, and requests that leave the connection open.
  NSMutableSet<NSString *> *_responding;
  NSMutableSet<NSString *> *_keptPeers;
  // Unused client sockets: @{ @"target", @"fd" }.
  NSMutableArray<NSDictionary *> *_idle;
}
RCT_EXPORT_MODULE(LanHttp)
+ (BOOL)requiresMainQueueSetup { return NO; }
- (NSString *)event:(NSString *)suffix { return [NSStringFromClass(self.class) isEqual:@"ModelTransferHttp"] ? [@"ModelTransfer" stringByAppendingString:suffix] : [@"Lan" stringByAppendingString:suffix]; }
// Model transfers request several chunks at once (MAX_WINDOW in src/nearby/protocol.ts).
- (BOOL)keepsAlive { return [NSStringFromClass(self.class) isEqual:@"ModelTransferHttp"]; }
- (int)maxPeers { return [self keepsAlive] ? 8 : 4; }
- (NSArray<NSString *> *)supportedEvents { return @[[self event:@"Request"], [self event:@"Stopped"], [self event:@"Cancelled"]]; }
- (instancetype)init { if ((self = [super init])) { _listener = -1; _peers = [NSMutableDictionary new]; _clients = [NSMutableDictionary new]; _cancelledClients = [NSMutableSet new]; _reusedClients = [NSMutableSet new]; _connections = [NSMutableDictionary new]; _readingConnections = [NSMutableSet new]; _responding = [NSMutableSet new]; _keptPeers = [NSMutableSet new]; _idle = [NSMutableArray new]; } return self; }
- (void)endSession {
  @synchronized(self) {
    if (_listener >= 0) { shutdown(_listener, SHUT_RDWR); close(_listener); _listener = -1; }
    _key = nil;
    // Workers own close(); shutdown wakes pending reads without descriptor reuse races.
    for (NSNumber *fd in _connections.allValues) shutdown(fd.intValue, SHUT_RDWR);
    for (NSDictionary *entry in _idle) close([entry[@"fd"] intValue]);
    [_idle removeAllObjects];
    [_cancelledClients addObjectsFromArray:_clients.allKeys];
    for (NSNumber *fd in _clients.allValues) shutdown(fd.intValue, SHUT_RDWR);
  }
}
RCT_REMAP_METHOD(start, startPort:(double)port resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  [self startAtPort:port authorization:nil resolve:resolve reject:reject];
}
RCT_REMAP_METHOD(startWithAuthorization, startWithPort:(double)port authorization:(NSString *)authorization resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  if (![NSStringFromClass(self.class) isEqual:@"ModelTransferHttp"] || ![authorization rangeOfString:@"^[a-f0-9]{48}$" options:NSRegularExpressionSearch].length) { reject(@"TRANSFER_KEY", @"Invalid transfer authorization", nil); return; }
  [self startAtPort:port authorization:authorization resolve:resolve reject:reject];
}
- (void)startAtPort:(double)port authorization:(NSString *)authorization resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  @synchronized(self) {
    if (_listener >= 0 || port < 1024 || port > 65535 || floor(port) != port) { reject(@"LAN_START", @"Already hosting or invalid port.", nil); return; }
    struct ifaddrs *interfaces = NULL; NSString *ip = nil;
    if (getifaddrs(&interfaces) == 0) {
      for (struct ifaddrs *p = interfaces; p; p = p->ifa_next) {
        if (p->ifa_addr && p->ifa_addr->sa_family == AF_INET && strcmp(p->ifa_name, "en0") == 0) {
          char buffer[INET_ADDRSTRLEN]; inet_ntop(AF_INET, &((struct sockaddr_in *)p->ifa_addr)->sin_addr, buffer, sizeof(buffer));
          NSString *candidate = [NSString stringWithUTF8String:buffer]; if (privateIP(candidate)) { ip = candidate; break; }
        }
      }
      freeifaddrs(interfaces);
    }
    if (!ip) { reject(@"LAN_START", @"Connect this phone to Wi-Fi before hosting.", nil); return; }
    int fd = newSocket(); int yes = 1; setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));
    struct sockaddr_in address = {}; address.sin_len = sizeof(address); address.sin_family = AF_INET; address.sin_port = htons((uint16_t)port); inet_pton(AF_INET, ip.UTF8String, &address.sin_addr);
    if (bind(fd, (struct sockaddr *)&address, sizeof(address)) != 0 || listen(fd, [self maxPeers]) != 0) { close(fd); reject(@"LAN_START", @"Cannot listen on this Wi-Fi address. Port 8080 may be in use.", nil); return; }
    _listener = fd;
    unsigned char random[24]; arc4random_buf(random, sizeof(random)); NSMutableString *randomKey = [NSMutableString new];
    for (int i = 0; i < 24; i++) [randomKey appendFormat:@"%02x", random[i]];
    NSString *key = authorization ?: randomKey;
    _key = key;
    NSString *session = NSUUID.UUID.UUIDString;
    resolve(@{@"url":[NSString stringWithFormat:@"http://%@:%d", ip, (int)port], @"token":key, @"session":session});
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      while (YES) {
        @synchronized(self) { if (![self->_key isEqual:key]) break; }
        int socket = accept(fd, NULL, NULL);
        if (socket < 0) break;
        NSString *connection = NSUUID.UUID.UUIDString;
        @synchronized(self) {
          if (![self->_key isEqual:key] || self->_connections.count >= [self maxPeers]) { close(socket); continue; }
          self->_connections[connection] = @(socket);
        }
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
          [self serve:socket connection:connection key:key session:session];
        });
      }
      @synchronized(self) { if ([self->_key isEqual:key]) { close(fd); self->_listener = -1; [self sendEventWithName:[self event:@"Stopped"] body:@{@"session":session}]; } }
    });
  }
}
/** Answers one request, or several in turn when a model transfer keeps the connection open. */
- (void)serve:(int)socket connection:(NSString *)connection key:(NSString *)key session:(NSString *)session {
  int yes = 1; setsockopt(socket, SOL_SOCKET, SO_NOSIGPIPE, &yes, sizeof(yes)); setsockopt(socket, IPPROTO_TCP, TCP_NODELAY, &yes, sizeof(yes));
  struct timeval timeout = {10, 0}; setsockopt(socket, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
  setsockopt(socket, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
  NSString *identifier = nil; BOOL next = YES;
  @try {
    while (next) {
      next = NO;
      NSString *reading = NSUUID.UUID.UUIDString;
      @synchronized(self) { [_readingConnections addObject:reading]; }
      __weak LanHttp *weakSelf = self;
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC), dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        LanHttp *module = weakSelf;
        if (!module) return;
        @synchronized(module) { if ([module->_readingConnections containsObject:reading] && module->_connections[connection]) shutdown(socket, SHUT_RDWR); }
      });
      NSDictionary *http;
      @try { http = readHTTP(socket); } @finally { @synchronized(self) { [_readingConnections removeObject:reading]; } }
      NSArray *parts = [http[@"first"] componentsSeparatedByString:@" "];
      if (parts.count != 3 || ![parts[2] isEqual:@"HTTP/1.1"]) break;
      if (![http[@"headers"][@"authorization"] isEqual:[@"Bearer " stringByAppendingString:key]]) {
        reply(socket, 401, @"{\"error\":{\"message\":\"Access key required\"}}", NO); break;
      }
      BOOL keep = [self keepsAlive] && keepAlive(http);
      identifier = NSUUID.UUID.UUIDString;
      @synchronized(self) {
        if (![_key isEqual:key]) break;
        _peers[identifier] = @(socket);
        if (keep) [_keptPeers addObject:identifier];
      }
      [self sendEventWithName:[self event:@"Request"] body:@{@"id":identifier, @"session":session, @"method":parts[0], @"path":parts[1], @"body":http[@"body"]}];
      // Wait for the answer, then for the next request, until timeout/stop.
      NSTimeInterval end = NSProcessInfo.processInfo.systemUptime + 180;
      while (NSProcessInfo.processInfo.systemUptime < end) {
        struct pollfd item = {socket, POLLIN, 0}; int ready = poll(&item, 1, 100);
        BOOL waiting, answering;
        @synchronized(self) { if (![_key isEqual:key]) break; waiting = _peers[identifier] != nil; answering = [_responding containsObject:identifier]; }
        if (!waiting && !answering && !keep) break;
        if (ready == 0) continue;
        char byte; ssize_t n = recv(socket, &byte, 1, MSG_PEEK | MSG_DONTWAIT);
        if (n == 0 || (n < 0 && errno != EAGAIN && errno != EWOULDBLOCK)) break;
        // The next request can arrive just before respond() has finished its bookkeeping.
        if (answering) { usleep(500); continue; }
        if (n > 0 && keep && !waiting) { next = YES; break; }
        // More data is only valid as the next request, after this one was answered.
        if (n > 0 && keep) break;
        usleep(100000);
      }
    }
  } @catch (NSException *exception) {}
  BOOL cancelled = NO;
  while (YES) {
    @synchronized(self) {
      if (!identifier || ![_responding containsObject:identifier]) {
        if (identifier && _peers[identifier]) { [_peers removeObjectForKey:identifier]; [_keptPeers removeObject:identifier]; cancelled = [_key isEqual:key]; }
        [_connections removeObjectForKey:connection]; close(socket); break;
      }
    }
    usleep(1000);
  }
  if (cancelled) [self sendEventWithName:[self event:@"Cancelled"] body:@{@"id":identifier}];
}
RCT_REMAP_METHOD(respond, respondID:(NSString *)identifier status:(double)status body:(NSString *)body resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    NSNumber *number; BOOL keep = NO;
    @synchronized(self) {
      number = self->_peers[identifier]; [self->_peers removeObjectForKey:identifier];
      keep = [self->_keptPeers containsObject:identifier]; [self->_keptPeers removeObject:identifier];
      if (number) [self->_responding addObject:identifier];
    }
    if (number) {
      @try { reply(number.intValue, (NSInteger)status, body, keep); } @catch (NSException *exception) { keep = NO; }
      // Ends the connection and wakes its worker, which closes the descriptor.
      if (!keep) shutdown(number.intValue, SHUT_RDWR);
      @synchronized(self) { [self->_responding removeObject:identifier]; }
    }
    resolve(nil);
  });
}
RCT_REMAP_METHOD(stop, stopResolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) { [self endSession]; resolve(nil); }
RCT_REMAP_METHOD(request, requestID:(NSString *)identifier url:(NSString *)url token:(NSString *)token method:(NSString *)method body:(NSString *)body resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  NSURL *parsed = [NSURL URLWithString:url];
  NSRegularExpression *regex = [NSRegularExpression regularExpressionWithPattern:@"^[a-f0-9]{48}$" options:0 error:nil];
  NSData *bytes = [body dataUsingEncoding:NSUTF8StringEncoding];
  if (![parsed.scheme isEqual:@"http"] || !privateIP(parsed.host) || parsed.user || parsed.password || parsed.port.intValue < 1024 || parsed.port.intValue > 65535 || ![@[@"GET", @"POST"] containsObject:method] || ![regex numberOfMatchesInString:token options:0 range:NSMakeRange(0, token.length)] || bytes.length > 1048576) { reject(@"LAN_REQUEST", @"Invalid private LAN address, key, or request.", nil); return; }
  NSString *target = [NSString stringWithFormat:@"%@ %@", url, token]; int first = -1;
  @synchronized(self) {
    for (NSDictionary *entry in _idle) if ([entry[@"target"] isEqual:target]) { first = [entry[@"fd"] intValue]; [_idle removeObject:entry]; break; }
    BOOL found = first >= 0; if (!found) first = newSocket();
    _clients[identifier] = @(first);
    if (found) [_reusedClients addObject:identifier];
  }
  __weak LanHttp *weakSelf = self;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 180 * NSEC_PER_SEC), dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{ [weakSelf cancel:identifier]; });
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    int fd = first; BOOL reused, keep = NO; NSDictionary *answer = nil;
    @synchronized(self) { reused = [self->_reusedClients containsObject:identifier]; [self->_reusedClients removeObject:identifier]; }
    NSString *header = [NSString stringWithFormat:@"%@ %@ HTTP/1.1\r\nHost: %@:%@\r\nAuthorization: Bearer %@\r\nContent-Type: application/json\r\nContent-Length: %lu\r\nConnection: %@\r\n\r\n", method, parsed.path, parsed.host, parsed.port, token, (unsigned long)bytes.length, [self keepsAlive] ? @"keep-alive" : @"close"];
    NSMutableData *message = [[header dataUsingEncoding:NSUTF8StringEncoding] mutableCopy]; [message appendData:bytes];
    @try {
      NSDictionary *response = nil;
      if (reused) {
        // The other device may have closed an idle connection: try once more on a new one.
        @try { [self checkCancelled:identifier]; writeBytes(fd, message); response = readHTTP(fd); }
        @catch (NSException *exception) {
          int fresh = newSocket(); BOOL cancelled;
          @synchronized(self) { cancelled = [self->_cancelledClients containsObject:identifier]; if (!cancelled) { self->_clients[identifier] = @(fresh); close(fd); fd = fresh; } }
          if (cancelled) { close(fresh); @throw; }
        }
      }
      if (!response) {
        [self checkCancelled:identifier];
        struct sockaddr_in address = {}; address.sin_len = sizeof(address); address.sin_family = AF_INET; address.sin_port = htons(parsed.port.intValue); inet_pton(AF_INET, parsed.host.UTF8String, &address.sin_addr);
        fcntl(fd, F_SETFL, O_NONBLOCK);
        int result = connect(fd, (struct sockaddr *)&address, sizeof(address));
        if (result != 0) {
          struct pollfd item = {fd, POLLOUT, 0}; int error = 0; socklen_t length = sizeof(error);
          if (poll(&item, 1, 5000) <= 0 || getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &length) != 0 || error != 0) @throw [NSException exceptionWithName:@"LAN" reason:@"Connection failed" userInfo:nil];
        }
        [self checkCancelled:identifier];
        fcntl(fd, F_SETFL, 0);
        int yes = 1; setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &yes, sizeof(yes));
        writeBytes(fd, message); response = readHTTP(fd);
      }
      NSArray *parts = [response[@"first"] componentsSeparatedByString:@" "];
      if (parts.count < 2) @throw [NSException exceptionWithName:@"LAN" reason:@"Invalid response" userInfo:nil];
      [self checkCancelled:identifier];
      keep = [self keepsAlive] && keepAlive(response);
      answer = @{@"status":@([parts[1] integerValue]), @"body":response[@"body"]};
    } @catch (NSException *exception) {}
    NSDictionary *entry = @{@"target":target, @"fd":@(fd)};
    @synchronized(self) {
      if ([self->_cancelledClients containsObject:identifier]) keep = NO;
      [self->_clients removeObjectForKey:identifier]; [self->_cancelledClients removeObject:identifier];
      if (keep) [self->_idle addObject:entry]; else close(fd);
    }
    // Answer after the connection is available again, so the next request can use it.
    if (answer) resolve(answer);
    else reject(@"LAN_REQUEST", @"LAN request failed. Check Wi-Fi, address, access key, local network permission, and that the host is open.", nil);
    if (!keep) return;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC), dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      LanHttp *module = weakSelf;
      if (!module) return;
      @synchronized(module) {
        NSUInteger index = [module->_idle indexOfObjectIdenticalTo:entry];
        if (index != NSNotFound) { [module->_idle removeObjectAtIndex:index]; close(fd); }
      }
    });
  });
}
- (void)checkCancelled:(NSString *)identifier {
  @synchronized(self) { if ([_cancelledClients containsObject:identifier]) @throw [NSException exceptionWithName:@"LAN" reason:@"Cancelled" userInfo:nil]; }
}
RCT_EXPORT_METHOD(cancel:(NSString *)identifier) { @synchronized(self) { NSNumber *fd = _clients[identifier]; if (fd) { [_cancelledClients addObject:identifier]; shutdown(fd.intValue, SHUT_RDWR); } } }
- (void)invalidate { [self endSession]; [super invalidate]; }
@end

// Independent transport instance; inherited exported methods are registered by React Native.
@interface ModelTransferHttp : LanHttp
@end
@implementation ModelTransferHttp
RCT_EXPORT_MODULE(ModelTransferHttp)
@end
