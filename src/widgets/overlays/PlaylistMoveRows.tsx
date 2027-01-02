import { showToast } from '@/components/overlay';
import { PanelRow } from '@/components/ui/PanelRow';
import { playlist, useLoadedPlaylistDetail } from '@/core/playlist';
import { t, useT } from '@/i18n';
import { isSameMediaRef, mediaKey } from '@/utils/media';

import type { ActionSheetItem } from './ActionSheetPanel';
import type { MusicItem } from '@/types';

/** 单曲和多选共用。selected 由列表按展示顺序提供，点按后才构造完整新序。 */
function playlistMoveActions(
    items: readonly MusicItem[],
    selected: readonly MusicItem[],
    onMove: (order: readonly MusicItem[]) => void,
): ActionSheetItem[] {
    if (!selected.length || selected.length >= items.length) return [];
    const at = (start: number) =>
        selected.every((song, i) => isSameMediaRef(song, items[start + i]!));
    const move = (toTop: boolean) => {
        const keys = new Set(selected.map(mediaKey));
        const rest = items.filter(song => !keys.has(mediaKey(song)));
        onMove(toTop ? [...selected, ...rest] : [...rest, ...selected]);
    };
    return [
        {
            icon: 'list-start',
            label: t('media.moveToTop'),
            disabled: at(0),
            onPress: () => move(true),
        },
        {
            icon: 'list-end',
            label: t('media.moveToBottom'),
            disabled: at(items.length - selected.length),
            onPress: () => move(false),
        },
    ];
}

function PlaylistMoveRows({
    playlistId,
    item,
    close,
}: {
    playlistId: string;
    item: MusicItem;
    close: () => void;
}) {
    const translate = useT();
    // 搜索页持有旧快照，移动时始终以所属歌单的完整、最新顺序为准。
    const items = useLoadedPlaylistDetail(playlistId)?.musicList;
    if (!items || !items.some(song => isSameMediaRef(song, item))) return null;
    const actions = playlistMoveActions(items, [item], order => {
        close();
        playlist
            .reorderLocalPlaylistMusic(playlistId, order)
            .catch(() =>
                showToast(translate('feedback.operationFailed'), {
                    type: 'error',
                }),
            );
    });
    return (
        <>
            {actions.map(action => (
                <PanelRow key={action.icon} {...action} />
            ))}
        </>
    );
}

export { PlaylistMoveRows, playlistMoveActions };
