import { exists, stat } from '@dr.pogodin/react-native-fs';

import { getNetworkClass } from '@/infra/network';

import { SourceResolver } from './sourceResolver';

import type { SourceResolverDeps } from './sourceResolver';
import type { DownloadedEntry } from '@/core/download';
import type { IMediaMeta } from '@/core/mediaMeta';
import type { MusicItem } from '@/types';

jest.mock('@dr.pogodin/react-native-fs', () => ({
    stat: jest.fn(),
    exists: jest.fn(),
}));
jest.mock('@/infra/network', () => ({
    getNetworkClass: jest.fn(async () => 'unknown'),
    onNetworkClassChange: jest.fn(),
}));
jest.mock('@/infra/storage', () => ({}));
jest.mock('@/infra/timer', () => ({
    withTimeout: <T>(promise: Promise<T>) => promise,
}));
jest.mock('@/native/audioEngine', () => ({
    StreamType: { Progressive: 'progressive' },
}));

const item = { platform: 'demo', id: 's1', title: 't' } as MusicItem;
const file: DownloadedEntry['file'] = {
    path: '/Documents/download/中文 #100%.m4a',
    extension: 'm4a',
    sizeBytes: 4096,
    completedAt: 1000,
    resolvedQuality: 'high',
};

function createResolver(files: ReturnType<IMediaMeta['getLocalFiles']> = []) {
    const getDownloadedFile = jest.fn(() => file);
    const resolveWith = jest.fn();
    const resolver = new SourceResolver({
        getDownloadedFile,
        mediaMeta: { getLocalFiles: () => files },
        config: { get: () => false },
        pluginManager: {},
        cache: { resolveWith, rememberStreamType: jest.fn() },
    } as unknown as SourceResolverDeps);
    return { resolver, getDownloadedFile, resolveWith };
}

function fileStat(size: number, regular = true) {
    return { isFile: () => regular, size } as Awaited<ReturnType<typeof stat>>;
}

beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(stat).mockResolvedValue(fileStat(file.sizeBytes));
    jest.mocked(exists).mockResolvedValue(true);
});

it('只有已完成记录时也能离线播放，保留实际音质，按段编码文件名', async () => {
    const { resolver, getDownloadedFile, resolveWith } = createResolver();
    expect(await resolver.resolve(item, 'standard')).toEqual({
        ok: true,
        source: {
            source: {
                url: 'file:///Documents/download/%E4%B8%AD%E6%96%87%20%23100%25.m4a',
            },
            quality: 'high',
            streamType: 'progressive',
        },
    });
    expect(getDownloadedFile).toHaveBeenCalledWith(item);
    expect(stat).toHaveBeenCalledWith(file.path);
    expect(exists).not.toHaveBeenCalled();
    expect(getNetworkClass).not.toHaveBeenCalled();
    expect(resolveWith).not.toHaveBeenCalled();
});

it('同一份坏文件同时出现在首选路径、下载库和本地库，重试只读其他副本', async () => {
    const { resolver, resolveWith } = createResolver([
        { path: file.path },
        { path: 'file://' + file.path },
        { path: '/copy.wav' },
    ]);
    expect(
        await resolver.resolve(item, 'standard', {
            preferredLocalPath: file.path,
            failedLocalPath: file.path,
        }),
    ).toMatchObject({ source: { source: { url: 'file:///copy.wav' } } });
    expect(stat).not.toHaveBeenCalled();
    expect(jest.mocked(exists).mock.calls).toEqual([['/copy.wav']]);
    expect(getNetworkClass).not.toHaveBeenCalled();
    expect(resolveWith).not.toHaveBeenCalled();
    expect(await resolver.resolve(item, 'standard')).toMatchObject({
        source: { quality: 'high' },
    });
});

it('坏文件没有其他副本时，重试仍遵守移动网络播放限制', async () => {
    const { resolver, resolveWith } = createResolver();
    jest.mocked(getNetworkClass).mockResolvedValueOnce('cellular');
    expect(
        await resolver.resolve(item, 'standard', {
            failedLocalPath: file.path,
        }),
    ).toEqual({ ok: false, reason: 'cellularBlocked' });
    expect(resolveWith).not.toHaveBeenCalled();
});

it('显式指定的文件优先，其次是已完成文件，再考虑旧路径', async () => {
    const { resolver } = createResolver([{ path: '/old.mp3', quality: 'low' }]);
    expect(await resolver.resolve(item, 'standard')).toMatchObject({
        source: { quality: 'high' },
    });
    expect(
        await resolver.resolve(item, 'standard', {
            preferredLocalPath: '/chosen.flac',
        }),
    ).toMatchObject({ source: { source: { url: 'file:///chosen.flac' } } });
    expect(stat).toHaveBeenCalledTimes(1);
    expect(jest.mocked(exists).mock.calls).toEqual([['/chosen.flac']]);
});

it.each([
    { name: '文件已移走', result: undefined },
    { name: '空文件', result: fileStat(0) },
    { name: '同名目录', result: fileStat(4096, false) },
])(
    '$name时只查一次，改播本地副本，恢复后可再播下载文件',
    async ({ result }) => {
        const { resolver, resolveWith } = createResolver([
            { path: file.path, quality: 'low' },
            { path: '/copy.mp3' },
        ]);
        if (result) {
            jest.mocked(stat).mockResolvedValueOnce(result);
        } else {
            jest.mocked(stat).mockRejectedValueOnce(new Error('ENOENT'));
        }
        expect(
            await resolver.resolve(item, 'standard', {
                preferredLocalPath: file.path,
            }),
        ).toMatchObject({ source: { source: { url: 'file:///copy.mp3' } } });
        expect(stat).toHaveBeenCalledTimes(1);
        expect(jest.mocked(exists).mock.calls).toEqual([['/copy.mp3']]);
        expect(await resolver.resolve(item, 'standard')).toMatchObject({
            source: { quality: 'high' },
        });
        expect(getNetworkClass).not.toHaveBeenCalled();
        expect(resolveWith).not.toHaveBeenCalled();
    },
);
