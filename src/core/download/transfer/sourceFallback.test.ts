import { downloadEngine } from '@/native/downloadEngine';
import { mediaKey } from '@/utils/media';

import { contentKeyOf, contentKeyVia } from './identity';
import { KeyedLock } from './keyedLock';
import { DownloadRegistry } from './registry';
import { Scheduler } from './scheduler';
import { DownloadSources } from './sourceFallback';

import type { IConfig } from '@/core/config';
import type { IPluginManager } from '@/core/plugin';
import type { DownloadErrorEvent } from '@/native/downloadEngine';
import type { MediaSource, MusicItem, QualityKey } from '@/types';

jest.mock('@/infra/storage', () => ({
    getOrCreateMMKV: () => ({ contains: () => false }),
    getStoreVersion: () => 0,
    setStoreVersion: jest.fn(),
    setObject: () => true,
}));
jest.mock('@/infra/paths', () => ({
    defaultDownloadDir: '/Documents/download',
}));
jest.mock('@/infra/network', () => ({
    getNetworkClass: async () => 'nonCellular',
    onNetworkClassChange: jest.fn(),
}));
jest.mock('@/native/specs/NativeTimer', () => {
    let fire: (event: { id: number }) => void;
    const timers = new Map<number, ReturnType<typeof setTimeout>>();
    return {
        onTimerFire(cb: typeof fire) {
            fire = cb;
        },
        setTimeout(id: number, ms: number) {
            timers.set(
                id,
                setTimeout(() => fire({ id }), ms),
            );
        },
        clearTimeout(id: number) {
            clearTimeout(timers.get(id));
            timers.delete(id);
        },
    };
});
jest.mock('@/native/downloadEngine', () => ({
    DownloadConflictStrategy: { Rename: 'rename' },
    downloadEngine: {
        start: jest.fn(async () => ({})),
        pause: jest.fn(async () => undefined),
        cancel: jest.fn(async () => undefined),
        onBegin: jest.fn(),
        onProgress: jest.fn(),
        onComplete: jest.fn(),
        onError: jest.fn(),
        onCanceled: jest.fn(),
        onPaused: jest.fn(),
        onNotificationAction: jest.fn(),
    },
}));

const item = {
    platform: 'original',
    id: '1',
    title: '测试曲',
    artist: 'A',
} as MusicItem;
const key = mediaKey(item);
const flush = () => jest.advanceTimersByTimeAsync(0);

function provider(platform: string) {
    const match = { ...item, platform, id: platform + '-song' };
    return {
        platform,
        supportedMethods: new Set(['search', 'getMediaSource']),
        methods: {
            search: jest.fn(async () => ({ data: [match] })),
            getMediaSource: jest.fn(
                async (): Promise<MediaSource | null> => ({
                    url: 'https://' + platform + '.invalid/file.mp3',
                }),
            ),
        },
    };
}

const primary = provider('original');
const other = provider('other');
const last = provider('last');

async function start(
    enabled = true,
    searchable = [primary, other, last],
    ownedQuality?: QualityKey,
) {
    const registry = new DownloadRegistry();
    const config = {
        subscribe: jest.fn(),
        get: (k: string) =>
            k === 'basic.tryChangeSourceWhenDownloadFail' ? enabled : undefined,
    } as unknown as IConfig;
    const plugins = {
        pickSourcePlugin: () => primary,
        getSearchablePlugins: () => searchable,
        isEnabled: (platform: string) =>
            searchable.some(p => p.platform === platform),
    } as unknown as IPluginManager;
    const scheduler = new Scheduler({
        registry,
        config,
        sources: new DownloadSources(plugins, config, () => ownedQuality),
        lock: new KeyedLock(),
        onCompleted: jest.fn(),
    });
    scheduler.subscribe();
    await scheduler.watchWifiGate();
    registry.put({
        item,
        mediaKey: key,
        enqueuedAt: 123,
        state: 'pending',
        requestedQuality: 'high',
    });
    scheduler.activate();
    await flush();
    return { scheduler, registry };
}

async function fail(code: string) {
    const { taskId, attemptId } = jest
        .mocked(downloadEngine.start)
        .mock.calls.at(-1)![0];
    const emit = jest.mocked(downloadEngine.onError).mock.calls[0]![0];
    emit({ taskId, attemptId, code } as DownloadErrorEvent);
    await flush();
}

beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    jest.clearAllMocks();
    primary.methods.getMediaSource.mockResolvedValue({
        url: 'https://original.invalid/file.mp3',
    });
});
afterEach(() => {
    jest.useRealTimers();
});

it('关闭换源，原插件无可下载地址时不搜索其他插件', async () => {
    primary.methods.getMediaSource.mockResolvedValue(null);
    const { registry } = await start(false);
    expect(registry.get(key)?.failure).toBe('sourceUnavailable');
    expect(other.methods.search).not.toHaveBeenCalled();
});

it('没有其他可用插件时，开启换源也给首选插件完整的解析时间', async () => {
    primary.methods.getMediaSource.mockImplementationOnce(
        () =>
            new Promise(resolve =>
                setTimeout(
                    () => resolve({ url: 'https://original.invalid/slow.mp3' }),
                    12000,
                ),
            ),
    );
    const { registry } = await start(true, [primary]);
    await jest.advanceTimersByTimeAsync(12000);
    expect(registry.get(key)?.state).toBe('downloading');
    expect(downloadEngine.start).toHaveBeenCalledTimes(1);
});

it('备用插件续传只复用同一首候选的断点，搜索结果变动时重新下载', async () => {
    primary.methods.getMediaSource.mockResolvedValue(null);
    const { scheduler, registry } = await start();
    const calls = jest.mocked(downloadEngine.start).mock.calls;
    const pause = jest.mocked(downloadEngine.onPaused).mock.calls[0]![0];
    const resume = async () => {
        scheduler.pause(key);
        pause(calls.at(-1)![0]);
        await flush();
        expect(registry.get(key)?.state).toBe('paused');
        scheduler.resume(key);
        await flush();
    };
    await resume();
    expect(calls[1]![0].stagingKey).toBe(calls[0]![0].stagingKey);
    other.methods.search.mockResolvedValueOnce({
        data: [{ ...item, platform: 'other', id: 'another-recording' }],
    });
    await resume();
    expect(calls[2]![0].stagingKey).not.toBe(calls[0]![0].stagingKey);
    expect(downloadEngine.cancel).toHaveBeenCalledWith(calls[0]![0].taskId);
    expect(registry.get(key)?.item).toEqual(item);
});

it('跳过同名翻唱和不同曲目，按匹配项解析，仍为原曲入账', async () => {
    primary.methods.getMediaSource.mockResolvedValue(null);
    other.methods.search.mockResolvedValueOnce({
        data: [
            { ...item, platform: 'other', artist: 'B' },
            { ...item, platform: 'other', title: '测试曲2' },
        ],
    });
    const { registry } = await start();
    expect(primary.methods.search).not.toHaveBeenCalled();
    expect(other.methods.getMediaSource).not.toHaveBeenCalled();
    expect(last.methods.search).toHaveBeenCalledWith('测试曲', 1, 'music');
    expect(last.methods.getMediaSource).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'last-song' }),
        'high',
    );
    expect(registry.get(key)?.item).toEqual(item);
    expect(downloadEngine.start).toHaveBeenCalledWith(
        expect.objectContaining({
            taskId: contentKeyVia(
                item,
                { resolvedQuality: 'high' },
                {
                    platform: 'last',
                    matchedId: 'last-song',
                },
            ),
            finalName: '测试曲 - A',
        }),
    );
});

it('升级时主插件只有低音质，换源后仍按原曲已有音质筛选', async () => {
    primary.methods.getMediaSource.mockResolvedValue({
        url: 'https://original.invalid/low.mp3',
        quality: 'low',
    });
    other.methods.getMediaSource.mockResolvedValueOnce({
        url: 'https://other.invalid/same.mp3',
        quality: 'standard',
    });
    const { registry } = await start(true, [primary, other], 'standard');
    expect(downloadEngine.start).toHaveBeenCalledTimes(1);
    expect(jest.mocked(downloadEngine.start).mock.calls[0]![0].url).toBe(
        'https://other.invalid/file.mp3',
    );
    expect(registry.get(key)?.transfer?.resolvedQuality).toBe('super');
});

it('传输报错后依次换源，断点隔离，耗尽后停止，手动重试重新从首选源开始', async () => {
    primary.methods.getMediaSource.mockResolvedValue({
        url: 'https://original.invalid/file.mp3',
    });
    const { registry, scheduler } = await start();
    await fail('http');
    await fail('notAudio');
    await fail('network');
    const calls = jest.mocked(downloadEngine.start).mock.calls;
    expect(calls.map(([r]) => r.stagingKey)).toEqual([
        contentKeyOf(item, 'high'),
        contentKeyVia(
            item,
            { resolvedQuality: 'high' },
            {
                platform: 'other',
                matchedId: 'other-song',
            },
        ),
        contentKeyVia(
            item,
            { resolvedQuality: 'high' },
            {
                platform: 'last',
                matchedId: 'last-song',
            },
        ),
    ]);
    expect(registry.get(key)).toMatchObject({
        state: 'failed',
        failure: 'network',
    });
    scheduler.retry(key);
    await flush();
    expect(calls[3]![0].taskId).toBe(calls[0]![0].taskId);
});

it.each(['diskFull', 'permission', 'io'])(
    '本地故障 %s 不自动换源',
    async code => {
        const { registry } = await start();
        await fail(code);
        expect(registry.get(key)?.state).toBe('failed');
        expect(other.methods.search).not.toHaveBeenCalled();
    },
);

it.each(['cancel', 'pause'] as const)(
    '传输中 %s 后收到网络错误，不得换源重新启动',
    async command => {
        const { scheduler, registry } = await start();
        scheduler[command](key);
        await fail('network');
        expect(other.methods.search).not.toHaveBeenCalled();
        expect(downloadEngine.start).toHaveBeenCalledTimes(1);
        expect(registry.get(key)?.state).toBe(
            command === 'pause' ? 'paused' : undefined,
        );
    },
);

it('单个插件超时让出解析机会，迟到结果不能继续请求或发起传输', async () => {
    let settle!: (value: null) => void;
    primary.methods.getMediaSource.mockImplementationOnce(
        () =>
            new Promise(resolve => {
                settle = resolve;
            }),
    );
    await start();
    await jest.advanceTimersByTimeAsync(10000);
    settle(null);
    await flush();
    expect(primary.methods.getMediaSource).toHaveBeenCalledTimes(1);
    expect(downloadEngine.start).toHaveBeenCalledTimes(1);
    expect(other.methods.getMediaSource).toHaveBeenCalledTimes(1);
});

it.each(['cancel', 'pause'] as const)(
    '搜索中 %s 后不再请求备选音源',
    async command => {
        let settle!: (value: { data: MusicItem[] }) => void;
        primary.methods.getMediaSource.mockResolvedValue(null);
        other.methods.search.mockImplementationOnce(
            () =>
                new Promise(resolve => {
                    settle = resolve;
                }),
        );
        const { scheduler, registry } = await start();
        scheduler[command](key);
        settle({ data: [{ ...item, platform: 'other' }] });
        await flush();
        expect(other.methods.getMediaSource).not.toHaveBeenCalled();
        expect(last.methods.search).not.toHaveBeenCalled();
        expect(downloadEngine.start).not.toHaveBeenCalled();
        expect(registry.get(key)?.state).toBe(
            command === 'pause' ? 'paused' : undefined,
        );
    },
);
