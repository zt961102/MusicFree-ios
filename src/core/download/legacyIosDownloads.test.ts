import { stat } from '@dr.pogodin/react-native-fs';

import { setIosSandboxDocumentsDir } from '@/infra/iosSandbox';
import { getOrCreateMMKV, setObject } from '@/infra/storage';
import { mediaKey } from '@/utils/media';

import { DownloadedLibrary } from './downloaded';
import { DOWNLOADED_STORE_ID } from './downloaded/types';
import { recoverLegacyIosDownloads } from './legacyIosDownloads';
import { DownloadRegistry } from './transfer/registry';
import { DOWNLOAD_STORE_ID } from './transfer/types';

import type { DownloadedFile } from './downloaded/types';
import type { ActiveDownloadRecord } from './transfer/types';
import type { ILocalMusic } from '@/core/localMusic';
import type { IMediaMeta } from '@/core/mediaMeta';
import type { MusicItem } from '@/types';

jest.mock('@dr.pogodin/react-native-fs', () => ({ stat: jest.fn() }));
jest.mock('@/native/specs/NativeTimer', () => ({ onTimerFire: jest.fn() }));
jest.mock('@/infra/paths', () => ({
    get defaultDownloadDir() {
        return mockDocs + '/download';
    },
}));
jest.mock('react-native-mmkv', () => ({
    createMMKV: () => {
        const data = new Map<string, string>();
        return {
            getNumber: () => 1,
            getAllKeys: () => [...data.keys()],
            contains: (key: string) => data.has(key),
            getString: (key: string) => data.get(key),
            set: (key: string, value: string) => data.set(key, value),
            remove: (key: string) => data.delete(key),
        };
    },
}));

const host =
    '/var/mobile/Containers/Data/Application/11111111-2222-3333-4444-555555555555/Documents';
const guest = '/Data/Application/Guest/Documents';
const mockDocs = host + guest;
const path = mockDocs + '/download/样本 #100%.wav';
const item = { platform: 'demo', id: '1', title: '样本' } as MusicItem;
const key = mediaKey(item);
const task: ActiveDownloadRecord = {
    item,
    mediaKey: key,
    enqueuedAt: 1000,
    state: 'failed',
    failure: 'unknown',
    requestedQuality: 'high',
    transfer: {
        resolvedQuality: 'high',
        contentKey: 'task',
        stagingKey: 'task',
        destDir: mockDocs + guest.repeat(3) + '/download',
    },
};
const file: DownloadedFile = {
    path: mockDocs + guest + '/download/样本 #100%.wav',
    sizeBytes: 1234,
    extension: 'wav',
    completedAt: 2000,
    resolvedQuality: 'high',
};
const disk = { size: 1234, isFile: () => true } as Awaited<
    ReturnType<typeof stat>
>;
const mediaMeta = { setDownloadData: jest.fn() } as unknown as IMediaMeta;
const localMusic = { addFile: jest.fn() } as unknown as ILocalMusic;
const downloaded = new DownloadedLibrary({ mediaMeta });

function seed(record = task, saved = file) {
    setObject(getOrCreateMMKV(DOWNLOAD_STORE_ID), key, record);
    setObject(getOrCreateMMKV(DOWNLOADED_STORE_ID), key, {
        item,
        mediaKey: key,
        file: saved,
    });
    return new DownloadRegistry();
}

beforeEach(() => {
    setIosSandboxDocumentsDir(mockDocs);
    jest.clearAllMocks();
    jest.mocked(stat).mockResolvedValue(disk);
});

afterEach(() => setIosSandboxDocumentsDir(''));

it('旧版已确认回执时恢复下载、播放路径和本地库，重启不重复补录', async () => {
    const registry = seed();
    await recoverLegacyIosDownloads(registry, downloaded, localMusic);
    const restored = new DownloadRegistry();
    await recoverLegacyIosDownloads(restored, downloaded, localMusic);
    expect(restored.list()).toEqual([]);
    expect(downloaded.get(item)?.file.path).toBe(path);
    expect(stat).toHaveBeenCalledWith(path);
    expect(mediaMeta.setDownloadData).toHaveBeenCalledWith(item, {
        path,
        quality: 'high',
    });
    expect(localMusic.addFile).toHaveBeenCalledTimes(1);
    expect(localMusic.addFile).toHaveBeenCalledWith({
        item,
        path,
        sizeBytes: 1234,
        addedAt: 2000,
    });
});

it.each([
    ['网络失败', { ...task, failure: 'network' }, file],
    ['入队时间缺失', { ...task, enqueuedAt: 0 }, file],
    ['旧文件', { ...task, enqueuedAt: 3000 }, file],
    ['其他音质', task, { ...file, resolvedQuality: 'standard' }],
] as const)('%s 不当成已完成', async (_name, record, saved) => {
    const registry = seed(record, saved);
    await recoverLegacyIosDownloads(registry, downloaded, localMusic);
    expect(registry.get(key)?.state).toBe('failed');
    expect(stat).not.toHaveBeenCalled();
});

it('普通沙盒不核验旧任务', async () => {
    const registry = seed();
    setIosSandboxDocumentsDir(host);
    await recoverLegacyIosDownloads(registry, downloaded, localMusic);
    expect(stat).not.toHaveBeenCalled();
    expect(localMusic.addFile).not.toHaveBeenCalled();
});

it('文件缺失或大小不符时保留失败任务供重试', async () => {
    jest.mocked(stat)
        .mockRejectedValueOnce(new Error('ENOENT'))
        .mockResolvedValueOnce({ ...disk, size: 10 });
    const registry = seed();
    await recoverLegacyIosDownloads(registry, downloaded, localMusic);
    await recoverLegacyIosDownloads(registry, downloaded, localMusic);
    expect(registry.get(key)?.state).toBe('failed');
    expect(localMusic.addFile).not.toHaveBeenCalled();
});

it('核验期间取消任务，不再补写播放路径或本地库', async () => {
    const registry = seed();
    jest.mocked(stat).mockImplementationOnce(async () => {
        registry.remove(key);
        return disk;
    });
    await recoverLegacyIosDownloads(registry, downloaded, localMusic);
    expect(mediaMeta.setDownloadData).not.toHaveBeenCalled();
    expect(localMusic.addFile).not.toHaveBeenCalled();
});
