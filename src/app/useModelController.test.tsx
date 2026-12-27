jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn().mockResolvedValue(null),
    setItem: jest.fn().mockResolvedValue(undefined),
  },
}));
import React from 'react';
import Renderer from 'react-test-renderer';
import { AppState } from 'react-native';
import { getBackendDevicesInfo, initLlama } from 'llama.rn';
import {
  useModelController,
  CATALOG,
  type ModelController,
} from './useModelController';
import { downloadVerifiedArtifact, downloadModel } from '../models/modelStore';
import { SUPPORTED_VISION_MODELS } from '../models/visionCatalog';
jest.mock('llama.rn', () => ({
  initLlama: jest.fn(),
  getBackendDevicesInfo: jest.fn().mockResolvedValue([]),
}));
jest.mock('react-native-fs', () => ({
  __esModule: true,
  default: { exists: jest.fn().mockResolvedValue(false) },
}));
jest.mock('react-native-blob-util', () => ({
  __esModule: true,
  default: { fs: { hash: jest.fn() } },
}));
jest.mock('../models/modelStore', () => ({
  getAvailableSpace: jest.fn().mockResolvedValue(10_000_000_000),
  isModelReady: jest.fn().mockResolvedValue(true),
  modelPath: (model: { fileName: string }) => `/models/${model.fileName}`,
  artifactPath: (file: string) => `/models/${file}`,
  downloadModel: jest.fn().mockResolvedValue(undefined),
  downloadVerifiedArtifact: jest.fn().mockResolvedValue('projector'),
  deleteModel: jest.fn(),
}));
let models: ModelController;
function Harness() {
  models = useModelController();
  return null;
}
const context = () => ({
  completion: jest.fn().mockResolvedValue({ text: 'READY' }),
  stopCompletion: jest.fn().mockResolvedValue(undefined),
  release: jest.fn().mockResolvedValue(undefined),
  initMultimodal: jest.fn().mockResolvedValue(true),
});
let renderer: Renderer.ReactTestRenderer;
let lifecycle: (state: string) => void;
beforeEach(async () => {
  jest.clearAllMocks();
  (getBackendDevicesInfo as jest.Mock).mockResolvedValue([]);
  Object.defineProperty(AppState, 'currentState', {
    value: 'active',
    configurable: true,
  });
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    event: string,
    callback: (state: string) => void,
  ) => {
    if (event === 'change') lifecycle = callback;
    return { remove: jest.fn() };
  }) as never);
  await Renderer.act(async () => {
    renderer = Renderer.create(<Harness />);
  });
});
afterEach(async () => {
  await Renderer.act(async () => renderer.unmount());
  jest.restoreAllMocks();
});
test('releases the previous model before initializing a replacement', async () => {
  const first = context(),
    second = context();
  (initLlama as jest.Mock)
    .mockResolvedValueOnce(first)
    .mockImplementationOnce(async () => {
      expect(first.release).toHaveBeenCalledTimes(1);
      return second;
    });
  await Renderer.act(async () => {
    await models.load(CATALOG[0]);
  });
  await Renderer.act(async () => {
    await models.load(CATALOG[1]);
  });
  expect(models.model.id).toBe(CATALOG[1].id);
  expect(models.context).toBe(second);
});
test('uses a load-failed state so retry does not redownload a valid GGUF', async () => {
  (initLlama as jest.Mock).mockRejectedValueOnce(
    new Error('Not enough memory'),
  );
  await Renderer.act(async () => {
    await models.load(CATALOG[0]);
  });
  expect(models.states[CATALOG[0].id]).toBe('load-failed');
  expect(models.errors[CATALOG[0].id]).toBe('Not enough memory');
});
test.each(['promise', 'undefined', 'throw', 'reject'])(
  'stops and releases an active context on background when stop returns %s',
  async stopBehavior => {
    const active = context();
    active.stopCompletion.mockImplementation(() => {
      if (stopBehavior === 'throw') throw new Error('Stop failed');
      if (stopBehavior === 'reject')
        return Promise.reject(new Error('Stop failed'));
      if (stopBehavior === 'undefined') return undefined;
      return Promise.resolve();
    });
    (initLlama as jest.Mock).mockResolvedValueOnce(active);
    await Renderer.act(async () => {
      await models.load(CATALOG[0]);
    });
    await Renderer.act(async () => {
      lifecycle('background');
    });
    expect(active.stopCompletion).toHaveBeenCalledTimes(1);
    expect(active.release).toHaveBeenCalledTimes(1);
    expect(models.context).toBeNull();
    expect(models.states[CATALOG[0].id]).toBe('ready');
  },
);
test('discards a load completed after the app leaves the foreground', async () => {
  const active = context();
  let resolve: (value: unknown) => void = () => {};
  (initLlama as jest.Mock).mockImplementationOnce(
    () =>
      new Promise(r => {
        resolve = r;
      }),
  );
  let loading: Promise<boolean>;
  await Renderer.act(async () => {
    loading = models.load(CATALOG[0]);
  });
  await Renderer.act(async () => {
    lifecycle('background');
    resolve(active);
    await loading;
  });
  expect(active.release).toHaveBeenCalledTimes(1);
  expect(models.context).toBeNull();
});
test.each([
  { gpu: false, metal: true, results: [true], expected: [false] },
  { gpu: true, metal: true, results: [true], expected: [true] },
  { gpu: true, metal: true, results: [false, true], expected: [true, false] },
  { gpu: true, metal: false, results: [true], expected: [false] },
])(
  'loads the vision projector on a working backend (gpu: $gpu, metal: $metal, tries: $expected)',
  async ({ gpu, metal, results, expected }) => {
    (getBackendDevicesInfo as jest.Mock).mockResolvedValue([
      { type: 'gpu', metadata: { supportsMTLGPUFamilyApple7: metal } },
    ]);
    const native = { ...context(), gpu };
    results.forEach(value =>
      native.initMultimodal.mockResolvedValueOnce(value),
    );
    (initLlama as jest.Mock).mockResolvedValueOnce(native);
    await Renderer.act(async () => {
      expect(await models.load(SUPPORTED_VISION_MODELS[0])).toBe(true);
    });
    expect(
      native.initMultimodal.mock.calls.map(([options]) => options.use_gpu),
    ).toEqual(expected);
  },
);
test('a vision model fails to load when neither backend accepts the projector', async () => {
  (getBackendDevicesInfo as jest.Mock).mockResolvedValue([
    { type: 'gpu', metadata: { supportsMTLGPUFamilyApple7: true } },
  ]);
  const native = { ...context(), gpu: true };
  native.initMultimodal.mockResolvedValue(false);
  (initLlama as jest.Mock).mockResolvedValueOnce(native);
  const vision = SUPPORTED_VISION_MODELS[0];
  await Renderer.act(async () => {
    expect(await models.load(vision)).toBe(false);
  });
  expect(native.release).toHaveBeenCalledTimes(1);
  expect(models.states[vision.id]).toBe('load-failed');
  expect(models.errors[vision.id]).toContain('projector');
});
test('a system prompt does not interrupt loading or unload the model', async () => {
  const native = context();
  (initLlama as jest.Mock).mockImplementationOnce(async () => {
    lifecycle('inactive');
    return native;
  });
  await Renderer.act(async () => {
    expect(await models.load(CATALOG[0])).toBe(true);
  });
  await Renderer.act(async () => lifecycle('inactive'));
  expect(native.release).not.toHaveBeenCalled();
  expect(models.context).toBe(native);
});
test('downloads the declared vision projector as a separate verified artifact', async () => {
  await Renderer.act(async () => {
    await models.download(CATALOG[1]);
  });
  const vision = SUPPORTED_VISION_MODELS[0];
  expect(downloadVerifiedArtifact).toHaveBeenCalledWith(
    expect.objectContaining({
      fileName: vision.projectorFileName,
      url: vision.projectorUrl,
      sha256: vision.projectorSha256,
      byteSize: vision.projectorByteSize,
    }),
    expect.any(Function),
    '',
  );
});

test('loads the selected context length and clears it on offload', async () => {
  const native = context();
  (initLlama as jest.Mock).mockResolvedValue(native);
  await Renderer.act(async () => {
    expect(await models.load(CATALOG[0], 4096)).toBe(true);
  });
  expect(initLlama).toHaveBeenCalledWith(
    expect.objectContaining({ n_ctx: 4096 }),
  );
  expect(models.loadedContextLength).toBe(4096);
  await Renderer.act(async () => {
    await models.offload();
  });
  expect(models.loadedContextLength).toBeNull();
});
test('keeps the model loaded while the native image picker is open', async () => {
  const native = context();
  (initLlama as jest.Mock).mockResolvedValue(native);
  await Renderer.act(async () => {
    await models.load(CATALOG[0]);
  });
  await Renderer.act(async () => {
    models.setExternalUIActive(true);
    lifecycle('background');
  });
  expect(native.release).not.toHaveBeenCalled();
  await Renderer.act(async () => {
    models.setExternalUIActive(false);
  });
  expect(native.release).toHaveBeenCalled();
});

test('uses the current shared token for model/projector retries and removes it completely', async () => {
  await Renderer.act(async () => {
    models.setHfToken(' hf_first ');
  });
  await Renderer.act(async () => {
    await models.download(CATALOG[1]);
  });
  expect(downloadModel).toHaveBeenLastCalledWith(
    CATALOG[1],
    expect.any(Function),
    expect.any(Function),
    'hf_first',
  );
  expect(downloadVerifiedArtifact).toHaveBeenLastCalledWith(
    expect.any(Object),
    expect.any(Function),
    'hf_first',
  );
  await Renderer.act(async () => {
    models.setHfToken('hf_second');
  });
  await Renderer.act(async () => {
    await models.download(CATALOG[0]);
  });
  expect(downloadModel).toHaveBeenLastCalledWith(
    CATALOG[0],
    expect.any(Function),
    expect.any(Function),
    'hf_second',
  );
  await Renderer.act(async () => {
    models.setHfToken('');
  });
  await Renderer.act(async () => {
    await models.download(CATALOG[0]);
  });
  expect(downloadModel).toHaveBeenLastCalledWith(
    CATALOG[0],
    expect.any(Function),
    expect.any(Function),
    '',
  );
});
