import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { showToast } from '@/components/overlay';
import {
    FAVORITE_PLAYLIST_ID,
    Playlist,
    PlaylistMusicSortMode,
    providePlaylist,
} from '@/core/playlist';

import { useLocalPlaylistSource } from './useLocalPlaylistSource';

import type { IConfig } from '@/core/config';
import type { IErrorLog } from '@/core/errorLog';
import type { MusicItem } from '@/types';

jest.mock('@react-navigation/native', () => ({ useNavigation: () => ({}) }));
jest.mock('@dr.pogodin/react-native-fs', () => ({}));
jest.mock('@/infra/paths', () => ({ basePath: '/test' }));
jest.mock('@/components/overlay', () => ({ showToast: jest.fn() }));
jest.mock('@/widgets/overlays/ConfirmDialog', () => ({}));
jest.mock('@/core/errorLog', () => ({ errorLog: { capture: jest.fn() } }));

// 只替换设备存储，排序、加入、持久化和重载都走实际的歌单实现。
const mockStores = new Map<string, Map<string, string>>();
jest.mock('@/infra/storage', () => ({
    getStoreVersion: () => 2,
    getOrCreateMMKV: (id: string) => {
        const store = mockStores.get(id) ?? new Map<string, string>();
        mockStores.set(id, store);
        return {
            getString: (key: string) => store.get(key),
            set: (key: string, value: string) => store.set(key, value),
            remove: (key: string) => store.delete(key),
        };
    },
}));

function song(id: string, title = id): MusicItem {
    return {
        id,
        title,
        artist: 'A',
        platform: 'test',
        album: '',
        duration: 1,
        artwork: '',
    };
}

async function openLibrary() {
    const instance = new Playlist({
        config: {
            get: () => PlaylistMusicSortMode.Title,
            isValid: () => true,
        } as unknown as IConfig,
        errorLog: { capture: jest.fn() } as unknown as IErrorLog,
    });
    await instance.setup();
    providePlaylist(instance);
    return instance;
}

let source: ReturnType<typeof useLocalPlaylistSource>;
let renderer: ReactTestRenderer | undefined;

function Probe({ id }: { id: string }) {
    source = useLocalPlaylistSource(id);
    return null;
}

async function openDetail(id: string) {
    await act(async () => {
        renderer = create(<Probe id={id} />);
    });
}

beforeEach(() => {
    mockStores.clear();
    jest.clearAllMocks();
});

afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
});

it.each(['user', 'favorite'])(
    '%s：反转展示序后新歌在最前，重启仍保留',
    async kind => {
        const library = await openLibrary();
        const id =
            kind === 'favorite'
                ? FAVORITE_PLAYLIST_ID
                : await library.createLocalPlaylist({ title: '歌单' });
        await library.addMusicToLocalPlaylist(id, [
            song('b'),
            song('a1', 'a'),
            song('a2', 'a'),
        ]);
        await openDetail(id);
        const original = source.musicList;
        expect(original.map(m => m.id)).toEqual(['a1', 'a2', 'b']);
        const reverse = source.sort!.options.find(o => o.label === '反转排序')!;
        await act(async () => {
            source.sort!.onSelect(reverse.key);
        });
        expect(source.sort!.activeKey).toBe(PlaylistMusicSortMode.Manual);
        expect(source.musicList.map(m => m.id)).toEqual(['b', 'a2', 'a1']);
        expect(original.map(m => m.id)).toEqual(['a1', 'a2', 'b']);
        await act(async () => {
            await library.addMusicToLocalPlaylist(id, song('z'));
        });
        expect(source.musicList.map(m => m.id)).toEqual(['z', 'b', 'a2', 'a1']);
        act(() => renderer?.unmount());
        renderer = undefined;
        const reopened = await openLibrary();
        const detail = await reopened.loadLocalPlaylist(id);
        expect(detail?.sortMode).toBe(PlaylistMusicSortMode.Manual);
        expect(detail?.musicList.map(m => m.id)).toEqual([
            'z',
            'b',
            'a2',
            'a1',
        ]);
    },
);

it('不足两首不提供反转，连续反转两次恢复原序，仍可改为按标题排序', async () => {
    const library = await openLibrary();
    const id = await library.createLocalPlaylist({ title: '歌单' });
    await openDetail(id);
    const hasReverse = () =>
        source.sort!.options.some(o => o.key === 'reverse');
    expect(hasReverse()).toBe(false);
    await act(async () => {
        await library.addMusicToLocalPlaylist(id, song('b'));
    });
    expect(hasReverse()).toBe(false);
    await act(async () => {
        await library.addMusicToLocalPlaylist(id, song('a'));
    });
    expect(hasReverse()).toBe(true);
    for (const expected of [
        ['b', 'a'],
        ['a', 'b'],
    ]) {
        await act(async () => {
            source.sort!.onSelect('reverse');
        });
        expect(source.musicList.map(m => m.id)).toEqual(expected);
    }
    await act(async () => {
        source.sort!.onSelect(PlaylistMusicSortMode.TitleDesc);
    });
    expect(source.sort!.activeKey).toBe(PlaylistMusicSortMode.TitleDesc);
    expect(source.musicList.map(m => m.id)).toEqual(['b', 'a']);
});

it('排序菜单打开后加入新歌，过期的反转操作不会覆盖新歌', async () => {
    const library = await openLibrary();
    const id = await library.createLocalPlaylist({ title: '歌单' });
    await library.addMusicToLocalPlaylist(id, [song('a'), song('b')]);
    await openDetail(id);
    const oldMenu = source.sort!;
    await act(async () => {
        await library.addMusicToLocalPlaylist(id, song('c'));
        oldMenu.onSelect('reverse');
    });
    expect(source.musicList.map(m => m.id)).toEqual(['a', 'b', 'c']);
    expect(showToast).toHaveBeenCalledWith('操作失败', { type: 'error' });
});
