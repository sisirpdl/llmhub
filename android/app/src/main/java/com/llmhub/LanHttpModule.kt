package com.llmhub

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.*
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.ViewManager
import java.net.*
import java.io.*
import java.security.SecureRandom
import java.util.concurrent.*

/** Small bounded HTTP/1.1 transport. Inference remains in the JS-owned llama context. */
class LanHttpModule(context: ReactApplicationContext, private val moduleName: String = "LanHttp") : ReactContextBaseJavaModule(context) {
  private val workers = Executors.newCachedThreadPool()
  private val timers = ScheduledThreadPoolExecutor(1).apply { setRemoveOnCancelPolicy(true) }
  @Volatile private var server: ServerSocket? = null
  private class Peer(val socket: Socket, val keep: Boolean)
  private class Idle(val target: String, val socket: Socket, val input: InputStream)
  private val peers = ConcurrentHashMap<String, Peer>()
  private val connections = ConcurrentHashMap.newKeySet<Socket>()
  private val idle = ConcurrentLinkedDeque<Idle>()
  private val clients = ConcurrentHashMap<String, Socket>()
  @Volatile private var key = ""
  // Model transfers request several chunks at once (MAX_WINDOW in src/nearby/protocol.ts).
  private val keepsAlive = moduleName == "ModelTransferHttp"
  private val maxPeers = if (keepsAlive) 8 else 4
  override fun getName() = moduleName
  private fun emit(name: String, value: WritableMap) {
    reactApplicationContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(if (moduleName == "LanHttp") name else name.replace("Lan", "ModelTransfer"), value)
  }
  private fun privateIp(ip: String): Boolean {
    val p = ip.split('.').map { it.toIntOrNull() ?: -1 }
    return p.size == 4 && p.all { it in 0..255 } && (p[0] == 10 || p[0] == 127 || (p[0] == 192 && p[1] == 168) || (p[0] == 172 && p[1] in 16..31))
  }
  private fun line(input: InputStream): String {
    val bytes = ByteArrayOutputStream()
    while (true) {
      val byte = input.read()
      if (byte < 0) throw EOFException()
      if (byte == 10) break
      if (bytes.size() >= 8192) throw IOException("HTTP header too large")
      if (byte != 13) bytes.write(byte)
    }
    return bytes.toString("UTF-8")
  }
  private fun read(input: InputStream): Triple<String, Map<String,String>, String> {
    val first = line(input)
    val headers = mutableMapOf<String,String>()
    var size = first.length
    while (true) {
      val header = line(input)
      size += header.length
      require(size < 16384) { "HTTP headers too large" }
      if (header.isEmpty()) break
      val pair = header.split(':', limit = 2)
      require(pair.size == 2)
      val name = pair[0].lowercase()
      require(!headers.containsKey(name)) { "Duplicate HTTP header" }
      headers[name] = pair[1].trim()
    }
    require(!headers.containsKey("transfer-encoding")) { "Chunked requests are not supported" }
    val length = headers["content-length"]?.let { it.toIntOrNull() ?: error("Invalid content length") } ?: 0
    require(length in 0..1048576) { "HTTP body exceeds 1 MiB" }
    val body = ByteArray(length)
    var offset = 0
    while (offset < length) { val n = input.read(body, offset, length-offset); if (n < 0) throw EOFException(); offset += n }
    return Triple(first, headers, String(body, Charsets.UTF_8))
  }
  private fun reply(socket: Socket, status: Int, body: String, keep: Boolean) {
    val bytes = body.toByteArray(Charsets.UTF_8)
    val header = "HTTP/1.1 $status Response\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: ${if (keep) "keep-alive" else "close"}\r\n\r\n"
    socket.getOutputStream().apply { write(header.toByteArray() + bytes); flush() }
  }
  @ReactMethod fun addListener(name: String) { }
  @ReactMethod fun removeListeners(count: Double) { }
  @ReactMethod fun start(port: Double, promise: Promise) = startServer(port, null, promise)
  @ReactMethod fun startWithAuthorization(port: Double, authorization: String, promise: Promise) {
    if (moduleName != "ModelTransferHttp" || !authorization.matches(Regex("[a-f0-9]{48}"))) { promise.reject("TRANSFER_KEY", "Invalid transfer authorization"); return }
    startServer(port, authorization, promise)
  }
  private fun startServer(port: Double, authorization: String?, promise: Promise) {
    workers.execute {
      var started = false
      var listenerRef: ServerSocket? = null
      var sessionId = ""
      try {
        require(server == null) { "Already hosting" }
        require(port == port.toInt().toDouble() && port in 1024.0..65535.0)
        val address = NetworkInterface.getNetworkInterfaces().toList().filter { it.isUp && (it.name.startsWith("wlan") || it.name.startsWith("wifi")) }
          .flatMap { it.inetAddresses.toList() }.firstOrNull { it is Inet4Address && privateIp(it.hostAddress ?: "") }
          ?: error("Connect this phone to Wi-Fi before hosting.")
        val listener = ServerSocket().apply { reuseAddress = true; bind(InetSocketAddress(address, port.toInt()), maxPeers) }
        val bytes = ByteArray(24); SecureRandom().nextBytes(bytes)
        key = authorization ?: bytes.joinToString("") { "%02x".format(it) }
        server = listener
        listenerRef = listener
        val sessionKey = key
        sessionId = java.util.UUID.randomUUID().toString()
        started = true
        promise.resolve(Arguments.createMap().apply {putString("url", "http://${address.hostAddress}:${listener.localPort}");putString("token", key);putString("session", sessionId)})
        while (!listener.isClosed) {
          val socket = listener.accept()
          if (connections.size >= maxPeers) { socket.close(); continue }
          connections.add(socket)
          workers.execute { serve(socket, sessionKey, sessionId) }
        }
      } catch (error: Exception) {
        if (!started) promise.reject("LAN_START", error.message, error)
        else if (server === listenerRef) {server = null; emit("LanStopped", Arguments.createMap().apply { putString("session", sessionId) })}
        runCatching { listenerRef?.close() }
      }
    }
  }
  /** Answers one request, or several in turn when a model transfer keeps the connection open. */
  private fun serve(socket: Socket, sessionKey: String, sessionId: String) {
    var id: String? = null
    var deadline: ScheduledFuture<*> = timers.schedule(Runnable { runCatching { socket.close() } }, 10, TimeUnit.SECONDS)
    try {
      socket.tcpNoDelay = true
      val input = PushbackInputStream(BufferedInputStream(socket.getInputStream()), 1)
      while (true) {
        socket.soTimeout = 10000
        val (first, headers, body) = read(input)
        deadline.cancel(false)
        val parts = first.split(' ')
        require(parts.size == 3 && parts[2] == "HTTP/1.1")
        if (headers["authorization"] != "Bearer $sessionKey") { reply(socket, 401, "{\"error\":{\"message\":\"Access key required\"}}", false); return }
        val keep = keepsAlive && headers["connection"].equals("keep-alive", ignoreCase = true)
        val request = java.util.UUID.randomUUID().toString()
        id = request
        peers[request] = Peer(socket, keep)
        emit("LanRequest", Arguments.createMap().apply {putString("id",request);putString("session",sessionId);putString("method",parts[0]);putString("path",parts[1]);putString("body",body)})
        // Bound inference lifetime even if JS no longer handles requests.
        deadline = timers.schedule(Runnable { peers.remove(request)?.let { runCatching { socket.close() }; emit("LanCancelled", Arguments.createMap().apply { putString("id", request) }) } }, 180, TimeUnit.SECONDS)
        socket.soTimeout = 180000
        val next = input.read() // EOF when the requesting device cancels/disconnects.
        deadline.cancel(false)
        // More data is only valid as the next request, after this one was answered.
        if (next < 0 || !keep || peers.containsKey(request)) return
        input.unread(next)
        deadline = timers.schedule(Runnable { runCatching { socket.close() } }, 10, TimeUnit.SECONDS)
      }
    } catch (_: Exception) {
    } finally {
      deadline.cancel(false)
      id?.let { if (peers.remove(it) != null) emit("LanCancelled", Arguments.createMap().apply { putString("id", it) }) }
      connections.remove(socket)
      runCatching { socket.close() }
    }
  }
  @ReactMethod fun respond(id: String, status: Double, body: String, promise: Promise) {
    workers.execute {val peer = peers.remove(id); var keep = false
      try {if (peer != null) {reply(peer.socket,status.toInt(),body,peer.keep);keep = peer.keep};promise.resolve(null)}
      catch (error: Exception) {promise.reject("LAN_RESPONSE",error)} finally {if (!keep) peer?.socket?.close()} }
  }
  private fun closeConnections() {
    connections.forEach {runCatching {it.close()}};peers.clear()
    while (true) runCatching {(idle.poll() ?: return).socket.close()}
  }
  @ReactMethod fun stop(promise: Promise) {
    val old = server; server = null; key = ""; runCatching {old?.close()}
    closeConnections();promise.resolve(null)
  }
  @ReactMethod fun request(id: String, url: String, token: String, method: String, body: String, promise: Promise) {
    val target = "$url $token"
    val reused = if (keepsAlive) idle.firstOrNull { it.target == target && idle.remove(it) } else null
    clients[id] = reused?.socket ?: Socket()
    workers.execute {
      val deadline = timers.schedule(Runnable { clients[id]?.let { runCatching { it.close() } } }, 180, TimeUnit.SECONDS)
      try {
        val uri = URI(url)
        require(uri.scheme == "http" && privateIp(uri.host ?: "") && uri.userInfo == null && uri.port in 1024..65535 && (method == "GET" || method == "POST")) {"Use a private IPv4 LAN address and port."}
        require(token.matches(Regex("[a-f0-9]{48}"))) {"Invalid access key"}
        val bytes = body.toByteArray(Charsets.UTF_8);require(bytes.size <= 1048576)
        val header = "$method ${uri.rawPath} HTTP/1.1\r\nHost: ${uri.host}:${uri.port}\r\nAuthorization: Bearer $token\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: ${if (keepsAlive) "keep-alive" else "close"}\r\n\r\n"
        val message = header.toByteArray() + bytes
        fun send(socket: Socket, input: InputStream): Triple<String, Map<String,String>, String> { socket.getOutputStream().apply { write(message); flush() }; return read(input) }
        fun connect(socket: Socket): InputStream {
          socket.connect(InetSocketAddress(uri.host,uri.port),5000);socket.soTimeout = 180000;socket.tcpNoDelay = true
          return BufferedInputStream(socket.getInputStream())
        }
        var socket = clients[id] ?: throw IOException("Cancelled")
        var input = reused?.input ?: connect(socket)
        val (first, headers, response) = try { send(socket, input) } catch (error: IOException) {
          // The other device may have closed an idle connection; a cancelled request must stay cancelled.
          val fresh = Socket()
          if (reused == null || !clients.replace(id, socket, fresh)) throw error
          runCatching { socket.close() }
          socket = fresh; input = connect(fresh); send(fresh, input)
        }
        val status = first.split(' ')[1].toInt()
        // Whoever removes the entry owns the socket: a cancel in between has already closed it.
        if (keepsAlive && headers["connection"].equals("keep-alive", ignoreCase = true) && clients.remove(id, socket)) {
          val entry = Idle(target, socket, input)
          idle.push(entry)
          timers.schedule(Runnable { if (idle.remove(entry)) runCatching { socket.close() } }, 10, TimeUnit.SECONDS)
        }
        promise.resolve(Arguments.createMap().apply {putInt("status",status);putString("body",response)})
      } catch (error: Exception) {promise.reject("LAN_REQUEST", "LAN request failed. Check Wi-Fi, address, access key, and that the host is open.", error)}
      finally {deadline.cancel(false);clients.remove(id)?.close()}
    }
  }
  @ReactMethod fun cancel(id: String) {runCatching {clients.remove(id)?.close()}}
  override fun invalidate() {runCatching {server?.close()};closeConnections();clients.values.forEach {runCatching {it.close()}};workers.shutdownNow();timers.shutdownNow();super.invalidate()}
}
class LanHttpPackage : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = listOf(LanHttpModule(context), LanHttpModule(context, "ModelTransferHttp"), ModelTransferFiles(context), NearbyQrScanner(context))
  override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
