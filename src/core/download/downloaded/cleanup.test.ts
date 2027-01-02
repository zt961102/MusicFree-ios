import { readTags } from '@/infra/audioTags';
import { downloadEngine } from '@/native/downloadEngine';
import { encodeEmbeddedIdentity } from '@/utils/embeddedIdentity';
import { localPathToUri, mediaKey } from '@/utils/media';

import { DownloadCleanup } from './cleanup';
import { createReuseCheck } from './reuse';

import { DownloadedLibrary } from '.';

import type { CleanupDeps } from './cleanup';
import type { DownloadedEntry } from './types';
import type { ActiveDownloadRecord } from '../transfer/types';
import type { DownloadDeps } from '../types';
import type { IMediaMeta } from '@/core/mediaMeta';
import type { MediaRef, MusicItem, QualityKey } from '@/types';

jest.mock('@/native/downloadEngine', () => ({
    downloadEngine: {
        getActiveTasks: jest.fn(async () => []),
        getUnackedCompletions: jest.fn(async () => []),
    },
}));
jest.mock('@/infra/audioTags', () => ({ readTags: jest.fn() }));
jest.mock('@/infra/paths', () => ({ defaultDownloadDir: '/music' }));

const mockDisk = new Map<string, string>();
const mockRecords = new Map<string, DownloadedEntry>();
const mockTasks = new Map<string, ActiveDownloadRecord>();
const mockAnchors = new Map<string, { path: string; quality?: QualityKey }>();
const mockStat = (path: string) => {
    const bytes = mockDisk.get(path);
    if (bytes == null) throw new Error('missing');
    return {
        name: path.slice(path.lastIndexOf('/') + 1),
        size: bytes.length,
        path,
        mtime: new Date(123000),
        isFile: () => true,
        isDirectory: () => false,
    };
};

jest.mock('@dr.pogodin/react-native-fs', () => ({
    readDir: async (path: string) => [
        ...[...mockDisk.keys()]
            .filter(p => p.slice(0, p.lastIndexOf('/')) === path)
            .map(mockStat),
        ...(path === '/music'
            ? [{ name: 'sub', path: '/music/sub', isDirectory: () => true }]
            : []),
    ],
    stat: async (path: string) => mockStat(path),
    exists: async (path: string) => mockDisk.has(path),
    read: async (path: string) => mockDisk.get(path),
    hash: async (path: string) => {
        const { createHash } = jest.requireActual('crypto');
        return createHash('sha256').update(mockDisk.get(path)).digest('hex');
    },
}));
jest.mock('./store', () => ({
    getDownloadedEntries: () => mockRecords,
    openDownloadedStore: () => ({ getAllKeys: () => [...mockRecords.keys()] }),
    readDownloaded: (_: unknown, key: string) => mockRecords.get(key),
    writeDownloaded: (_: unknown, entry: DownloadedEntry) => {
        mockRecords.set(entry.mediaKey, entry);
        return entry;
    },
    removeDownloaded: (_: unknown, key: string) => mockRecords.delete(key),
}));

const song = {
    platform: 'demo',
    id: 'a',
    title: 'Song',
    artist: 'Singer',
    duration: 180,
} as MusicItem;
const key = mediaKey(song);
const current = jest.fn<MusicItem | null, []>();
const saved = jest.fn();
const meta = {
    getLocalFiles: (ref: MediaRef) => {
        const value = mockAnchors.get(mediaKey(ref));
        return value ? [value] : [];
    },
    setDownloadData: (
        ref: MediaRef,
        value: { path: string; quality: QualityKey },
    ) => mockAnchors.set(mediaKey(ref), value),
    setLocalPath: jest.fn((ref: MediaRef, path: string) =>
        mockAnchors.set(mediaKey(ref), { path }),
    ),
    clearLocalFile: (ref: MediaRef, path: string) => {
        if (mockAnchors.get(mediaKey(ref))?.path === path)
            mockAnchors.delete(mediaKey(ref));
    },
} as unknown as IMediaMeta;
const library = new DownloadedLibrary({ mediaMeta: meta });
const remove = jest.fn(async ([path]: string[]) => {
    mockDisk.delete(path!);
    library.onFilesDeleted([path!]);
    return { deleted: 1, failed: 0, failures: [] };
});
const deps = {
    getDir: () => '/music',
    getCurrentMusic: current,
    getQueue: () => [],
    mediaMeta: meta,
    localMusic: { getMusicList: () => [], deleteFilesAt: remove },
    downloaded: library,
    playlist: { snapshotLocalPlaylists: saved },
    registry: {
        isComplete: () => true,
        list: () => [...mockTasks.values()],
        get: (id: string) => mockTasks.get(id),
        remove: (id: string) => mockTasks.delete(id),
    },
} as unknown as CleanupDeps;
const scan = () => new DownloadCleanup(deps).scan(new AbortController().signal);
function owned(path: string, item = song) {
    library.recordFile({
        item,
        file: {
            path,
            sizeBytes: 5,
            extension: 'mp3',
            completedAt: 123000,
            resolvedQuality: 'standard',
        },
    });
}
function task() {
    const record: ActiveDownloadRecord = {
        mediaKey: key,
        item: song,
        requestedQuality: 'standard',
        state: 'pending',
        enqueuedAt: 50,
    };
    mockTasks.set(key, record);
    return record;
}
function tags(item: MusicItem, bitrateKbps: number) {
    return {
        fields: { MF_MUSICITEM: [encodeEmbeddedIdentity(item)!] },
        durationMs: 180000,
        bitrateKbps,
        sampleRateHz: 44100,
        channels: 2,
        hasCoverArt: false,
    };
}
beforeEach(() => {
    jest.clearAllMocks();
    mockDisk.clear();
    mockRecords.clear();
    mockAnchors.clear();
    mockTasks.clear();
    current.mockReturnValue(null);
    saved.mockResolvedValue([]);
    jest.mocked(readTags).mockRejectedValue(new Error('no tags'));
});

it('递归扫描无记录文件，等长不同内容不删，只按确认范围删除，保留原歌单离线身份', async () => {
    const keep = '/music/song.mp3';
    const path = '/music/sub/副本 #100%.mp3';
    mockDisk
        .set(keep, 'music')
        .set(path, 'music')
        .set('/music/other.mp3', 'other');
    const local = { ...song, platform: '本地', url: localPathToUri(path) };
    saved.mockResolvedValue([{ musicList: [local] }]);
    const preview = await scan();
    expect(preview.items).toMatchObject([
        { kind: 'duplicate', file: { path }, keep: { path: keep } },
    ]);
    expect(remove).not.toHaveBeenCalled();
    const report = await preview.apply(
        new Set([path, '/music/other.mp3', '/outside']),
    );
    expect(report).toEqual({ cleaned: 1, skipped: 0, bytes: 5 });
    expect(mockDisk.size).toBe(2);
    expect(meta.getLocalFiles(local)).toEqual([{ path: keep }]);
    expect(local.url).toBe(localPathToUri(path));
});

it('优先保留下载记录所在文件，多个身份共用后，升级一首不删除共享文件', async () => {
    const keep = '/music/a.mp3';
    const other = { ...song, id: 'b' };
    const third = { ...song, id: 'c' };
    for (const item of [song, other, third]) {
        const path = '/music/' + item.id + '.mp3';
        mockDisk.set(path, 'music');
        owned(path, item);
    }
    const preview = await scan();
    const result = await preview.apply(
        new Set(preview.items.map(i => i.file.path)),
    );
    expect(result.cleaned).toBe(2);
    for (const item of [song, other, third]) {
        expect(library.get(item)?.file.path).toBe(keep);
        expect(meta.getLocalFiles(item)[0]?.path).toBe(keep);
    }
    const file = {
        ...library.get(song)!.file,
        path: '/music/new.flac',
        resolvedQuality: 'super' as const,
    };
    expect(library.recordFile({ item: song, file })).toEqual({});
});

it('按歌曲身份和实测属性推荐更高音质；不处理同名不同歌；不同音质可不选', async () => {
    const path = '/music/a.mp3';
    const high = '/music/a.flac';
    mockDisk
        .set(path, 'music')
        .set(high, 'better audio')
        .set('/music/other.mp3', 'test');
    owned(path);
    jest.mocked(readTags).mockImplementation(async p =>
        tags(
            p.endsWith('other.mp3') ? { ...song, id: 'other' } : song,
            p === high ? 800 : 128,
        ),
    );
    const preview = await scan();
    expect(preview.items).toMatchObject([
        {
            kind: 'quality',
            file: { path },
            keep: { path: high, quality: 'super' },
        },
    ]);
    expect((await preview.apply(new Set())).cleaned).toBe(0);
    expect(mockDisk.size).toBe(3);
    expect((await preview.apply(new Set([path]))).cleaned).toBe(1);
    expect(library.get(song)?.file).toMatchObject({
        path: high,
        resolvedQuality: 'super',
        sizeBytes: 12,
    });
});

it('识别空文件、错误页、失效记录和本应用旧临时文件，保留暂停任务与其他应用临时文件', async () => {
    const part = 'a'.repeat(64);
    mockDisk
        .set('/music/empty.mp3', '')
        .set('/music/fail.mp3', '<html>error')
        .set('/music/x.tmp', 'x')
        .set('/music/tmp.part', 'x')
        .set('/music/.' + 'a.mp3.dltag.456.tmp', 'xxx')
        .set('/music/' + part + '.part', 'x')
        .set('/music/' + 'b'.repeat(64) + '.part', 'xx');
    owned('/music/gone.mp3');
    mockTasks.set('paused', {
        ...task(),
        mediaKey: 'paused',
        state: 'paused',
        transfer: {
            stagingKey: part,
            contentKey: part,
            resolvedQuality: 'standard',
        },
    });
    mockTasks.delete(key);
    const preview = await scan();
    expect(preview.items.map(row => row.kind).sort()).toEqual([
        'invalid',
        'invalid',
        'missing',
        'temporary',
        'temporary',
    ]);
    expect(
        (await preview.apply(new Set(preview.items.map(i => i.file.path))))
            .bytes,
    ).toBe(16);
    expect(mockDisk.size).toBe(3);
    expect(library.get(song)).toBeUndefined();
    expect(remove).toHaveBeenCalledTimes(4);
});

it.each(['file', 'keep', 'receipt', 'playing', 'anchor', 'task', 'record'])(
    '确认期间变化时跳过删除：%s',
    async reason => {
        const keep = '/music/keep.mp3';
        const path = '/music/duplicate.mp3';
        mockDisk.set(path, 'music').set(keep, 'music');
        saved.mockResolvedValue([
            { musicList: [{ ...song, url: localPathToUri(path) }] },
        ]);
        const preview = await scan();
        if (reason === 'file') mockDisk.set(path, 'other');
        if (reason === 'keep') mockDisk.delete(keep);
        if (reason === 'receipt')
            jest.mocked(
                downloadEngine.getUnackedCompletions,
            ).mockResolvedValueOnce([{ path }] as never);
        if (reason === 'playing')
            current.mockReturnValue({ ...song, url: localPathToUri(path) });
        if (reason === 'anchor')
            jest.mocked(meta.setLocalPath).mockImplementationOnce(
                () => undefined,
            );
        if (reason === 'task') {
            task();
            mockTasks.set(key, {
                ...task(),
                item: { ...song, title: 'duplicate', artist: '' },
            });
        }
        if (reason === 'record') owned(path);
        expect((await preview.apply(new Set([path]))).skipped).toBe(1);
        expect(remove).not.toHaveBeenCalled();
    },
);

it('队列不完整或扫描被取消时不生成删除计划', async () => {
    await expect(
        new DownloadCleanup({
            ...deps,
            registry: { isComplete: () => false } as never,
        }).scan(new AbortController().signal),
    ).rejects.toThrow();
    const controller = new AbortController();
    controller.abort();
    await expect(
        new DownloadCleanup(deps).scan(controller.signal),
    ).rejects.toThrow();
    expect(remove).not.toHaveBeenCalled();
});

it('没有记录但有同身份同音质的已下载文件时，恢复下载和离线入口并退出队列', async () => {
    const path = '/music/sub/renamed.mp3';
    mockDisk.set(path, 'music');
    jest.mocked(readTags).mockResolvedValue(tags(song, 128));
    const check = (record: ActiveDownloadRecord) =>
        createReuseCheck(
            { ...deps, config: { get: () => '' } } as unknown as DownloadDeps,
            deps.registry,
            library,
        )(record);
    expect(await check(task())).toEqual({ reused: true });
    expect(mockTasks.size).toBe(0);
    expect(library.get(song)?.file.path).toBe(path);
    expect(meta.getLocalFiles(song)[0]?.path).toBe(path);
});

it('批量下载的目录索引建立后移除记录，再次下载仍能复用原文件', async () => {
    const path = '/music/song.mp3';
    mockDisk.set(path, 'music');
    owned(path);
    const check = createReuseCheck(
        { ...deps, config: { get: () => '' } } as unknown as DownloadDeps,
        deps.registry,
        library,
    );
    const other = { ...song, id: 'other' };
    await check({ ...task(), item: other, mediaKey: mediaKey(other) });
    expect(library.forget(song)).toBe(true);
    expect(await check(task())).toEqual({ reused: true });
    expect(library.get(song)?.file.path).toBe(path);
    expect(mockTasks.size).toBe(0);
});

it('缓存中的首选文件已消失时，继续检查其他同曲副本', async () => {
    const first = '/music/song.flac';
    const second = '/music/song.mp3';
    mockDisk.set(first, 'lossless').set(second, 'music');
    jest.mocked(readTags).mockResolvedValue(tags(song, 128));
    const check = createReuseCheck(
        { ...deps, config: { get: () => '' } } as unknown as DownloadDeps,
        deps.registry,
        library,
    );
    const other = { ...song, id: 'other' };
    await check({ ...task(), item: other, mediaKey: mediaKey(other) });
    mockDisk.delete(first);
    expect(await check(task())).toEqual({ reused: true });
    expect(library.get(song)?.file.path).toBe(second);
});

it('预览后开始播放，仅能通过文件内的歌曲身份识别时也跳过清理', async () => {
    const path = '/music/duplicate.mp3';
    mockDisk.set(path, 'music').set('/music/a.mp3', 'music');
    jest.mocked(readTags).mockResolvedValue(tags(song, 128));
    const preview = await scan();
    expect(preview.items).toHaveLength(1);
    current.mockReturnValue(song);
    expect(await preview.apply(new Set([path]))).toMatchObject({
        cleaned: 0,
        skipped: 1,
    });
    expect(remove).not.toHaveBeenCalled();
});

it('同名不同身份、低音质、空文件不拦截下载，检查期间取消也不入库', async () => {
    const path = '/music/Song - Singer.mp3';
    mockDisk.set(path, 'music');
    const check = (record: ActiveDownloadRecord) =>
        createReuseCheck(
            { ...deps, config: { get: () => '' } } as unknown as DownloadDeps,
            deps.registry,
            library,
        )(record);
    jest.mocked(readTags)
        .mockResolvedValueOnce(tags({ ...song, id: 'other' }, 320))
        .mockResolvedValueOnce(tags(song, 64))
        .mockImplementationOnce(async () => {
            mockTasks.clear();
            return tags(song, 320);
        });
    expect(await check(task())).toBeUndefined();
    expect(await check(task())).toEqual({ ownedQuality: 'low' });
    expect(await check(task())).toBeUndefined();
    expect(library.get(song)).toBeUndefined();
    mockDisk.set(path, '');
    expect(await check(task())).toBeUndefined();
});
