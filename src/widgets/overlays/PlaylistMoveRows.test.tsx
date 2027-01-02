import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { showToast } from '@/components/overlay';
import { PanelRow } from '@/components/ui/PanelRow';
import { playlist, useLoadedPlaylistDetail } from '@/core/playlist';

import { PlaylistMoveRows, playlistMoveActions } from './PlaylistMoveRows';

import type { LocalPlaylistDetail } from '@/core/playlist';
import type { MusicItem } from '@/types';

jest.mock('@/components/overlay', () => ({ showToast: jest.fn() }));
jest.mock('@/components/ui/PanelRow', () => ({ PanelRow: 'PanelRow' }));
jest.mock('@/core/playlist', () => ({
    useLoadedPlaylistDetail: jest.fn(),
    playlist: { reorderLocalPlaylistMusic: jest.fn() },
}));

const first = { platform: 'p', id: '1' } as MusicItem;
const middle = { platform: 'q', id: '1' } as MusicItem;
const last = { platform: 'q', id: '2' } as MusicItem;
const songs = Object.freeze([first, middle, last]);
const save = jest.mocked(playlist.reorderLocalPlaylistMusic);
const close = jest.fn();
let renderer: ReactTestRenderer;

function open(item: MusicItem) {
    act(() => {
        renderer = create(
            <PlaylistMoveRows playlistId="list" item={item} close={close} />,
        );
    });
    return renderer.root.findAllByType(PanelRow);
}

describe('单曲移动', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        save.mockResolvedValue(undefined);
        jest.mocked(useLoadedPlaylistDetail).mockReturnValue({
            musicList: songs,
        } as LocalPlaylistDetail);
    });
    afterEach(() => {
        act(() => renderer.unmount());
    });

    it.each([
        ['移到最前', [middle, first, last]],
        ['移到最后', [first, last, middle]],
    ] as const)('%s，跨平台同 ID 的歌不会被误移', (label, expected) => {
        const rows = open({ ...middle });
        rows.find(row => row.props.label === label)!.props.onPress();
        expect(save).toHaveBeenCalledWith('list', expected);
        expect(close).toHaveBeenCalledTimes(1);
    });

    it.each([first, last])('已在边界时禁用对应操作', item => {
        const rows = open(item);
        expect(rows.map(row => row.props.disabled)).toEqual([
            item === first,
            item === last,
        ]);
    });

    it('已从歌单移除的搜索结果不再显示移动操作', () => {
        expect(open({ ...first, id: 'removed' })).toHaveLength(0);
    });

    it('保存失败给出反馈', async () => {
        save.mockRejectedValueOnce(new Error('io'));
        const rows = open(middle);
        await act(async () => {
            rows[0]!.props.onPress();
        });
        expect(showToast).toHaveBeenCalledWith('操作失败', { type: 'error' });
    });
});

it('批量移动不相邻歌曲，选中和未选中的歌曲各自保序', () => {
    const extra = { ...last, id: '3' };
    const move = jest.fn();
    const actions = playlistMoveActions(
        [...songs, extra],
        [middle, extra],
        move,
    );
    actions[0]!.onPress();
    expect(move).toHaveBeenCalledWith([middle, extra, first, last]);
    expect(actions[1]!.disabled).toBe(false);
    actions[1]!.onPress();
    expect(move).toHaveBeenLastCalledWith([first, last, middle, extra]);
});

it('空选、全选不提供移动，已在最前的一组只可移到最后', () => {
    const move = jest.fn();
    expect(playlistMoveActions(songs, [], move)).toEqual([]);
    expect(playlistMoveActions(songs, songs, move)).toEqual([]);
    const actions = playlistMoveActions(songs, [first, middle], move);
    expect(actions.map(a => a.disabled)).toEqual([true, false]);
});
