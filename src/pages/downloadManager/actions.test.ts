import { showToast } from '@/components/overlay';
import { download } from '@/core/download';
import { localMusic } from '@/core/localMusic';
import { showActionSheetPanel } from '@/widgets/overlays/ActionSheetPanel';
import { showConfirmDialog } from '@/widgets/overlays/ConfirmDialog';

import { showDownloadOverflowMenu } from './actions';

import type { DownloadedEntry } from '@/core/download';

jest.mock('@/widgets/overlays/DownloadCleanupPanel', () => ({
    showDownloadCleanup: jest.fn(),
}));
jest.mock('@/components/overlay', () => ({ showToast: jest.fn() }));
jest.mock('@/core/download', () => ({
    download: { getDownloaded: jest.fn(), cancelAll: jest.fn() },
}));
jest.mock('@/core/localMusic', () => ({
    localMusic: { requestFileWriteAccess: jest.fn(), deleteFilesAt: jest.fn() },
}));
jest.mock('@/i18n', () => ({ t: (key: string) => key }));
jest.mock('@/widgets/overlays/ActionSheetPanel', () => ({
    showActionSheetPanel: jest.fn(),
}));
jest.mock('@/widgets/overlays/ConfirmDialog', () => ({
    showConfirmDialog: jest.fn(),
}));

const empty = {
    downloading: 0,
    paused: 0,
    inProgress: 0,
    failed: 0,
};
const entry = (id: string) =>
    ({
        item: { platform: 'demo', id },
        file: { path: '/Documents/download/' + id + '.mp3', completedAt: 1 },
    } as DownloadedEntry);
const entries = [entry('1'), entry('2')];
const menu = () => jest.mocked(showActionSheetPanel).mock.calls[0]![0].items;

beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(showConfirmDialog).mockResolvedValue(true);
    jest.mocked(localMusic.requestFileWriteAccess).mockResolvedValue('granted');
    jest.mocked(localMusic.deleteFilesAt).mockResolvedValue({
        deleted: 2,
        failed: 0,
        failures: [],
    });
    jest.mocked(download.getDownloaded).mockImplementation(ref =>
        entry(ref.id),
    );
});

it('只剩已完成时也可以清空，仅删除下载文件', async () => {
    showDownloadOverflowMenu(empty, entries);
    expect(menu()).toHaveLength(2);
    expect(menu()[1]).toMatchObject({
        label: 'downloadManager.clearCompleted',
        danger: true,
    });
    await menu()[1]!.onPress();
    expect(showConfirmDialog).toHaveBeenCalledWith(
        expect.objectContaining({ danger: true }),
    );
    expect(localMusic.deleteFilesAt).toHaveBeenCalledWith(
        entries.map(e => e.file.path),
    );
    expect(download.cancelAll).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('feedback.deleted', {
        type: 'success',
    });
});

it('取消确认或权限被拒时不删文件', async () => {
    showDownloadOverflowMenu(empty, entries);
    jest.mocked(showConfirmDialog).mockResolvedValueOnce(false);
    await menu()[1]!.onPress();
    expect(localMusic.requestFileWriteAccess).not.toHaveBeenCalled();
    jest.mocked(localMusic.requestFileWriteAccess).mockResolvedValueOnce(
        'blocked',
    );
    await menu()[1]!.onPress();
    expect(localMusic.deleteFilesAt).not.toHaveBeenCalled();
});

it('不同于取消任务，跳过弹窗期间变更的记录，部分失败要提示', async () => {
    showDownloadOverflowMenu({ ...empty, inProgress: 1 }, entries);
    expect(menu().map(m => m.label)).toEqual([
        'downloadCleanupPanel.title',
        'downloadManager.cancelAll',
        'downloadManager.clearCompleted',
    ]);
    jest.mocked(download.getDownloaded).mockReturnValueOnce(entry('new'));
    jest.mocked(localMusic.deleteFilesAt).mockResolvedValueOnce({
        deleted: 0,
        failed: 1,
        failures: [{ code: 'io' }],
    });
    await menu()[2]!.onPress();
    expect(localMusic.deleteFilesAt).toHaveBeenCalledWith([
        entries[1]!.file.path,
    ]);
    expect(showToast).toHaveBeenCalledWith('downloadManager.clearFailed', {
        type: 'error',
    });
    expect(download.cancelAll).not.toHaveBeenCalled();
});

it('没有已完成记录时不展示清空操作', () => {
    showDownloadOverflowMenu(empty, []);
    expect(menu().map(item => item.label)).toEqual([
        'downloadCleanupPanel.title',
    ]);
});

it('同一路径重新下载的文件也不删', async () => {
    showDownloadOverflowMenu(empty, entries);
    jest.mocked(download.getDownloaded).mockImplementation(ref => {
        const current = entry(ref.id);
        return { ...current, file: { ...current.file, completedAt: 2 } };
    });
    await menu()[1]!.onPress();
    expect(localMusic.deleteFilesAt).not.toHaveBeenCalled();
});

it('重复点击只执行一次，删除异常后可以重新操作', async () => {
    showDownloadOverflowMenu(empty, entries);
    const clear = menu()[1]!.onPress;
    jest.mocked(localMusic.deleteFilesAt).mockRejectedValueOnce(
        new Error('io'),
    );
    await Promise.all([clear(), clear()]);
    expect(showConfirmDialog).toHaveBeenCalledTimes(1);
    expect(localMusic.deleteFilesAt).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith('feedback.operationFailed', {
        type: 'error',
    });
    await clear();
    expect(localMusic.deleteFilesAt).toHaveBeenCalledTimes(2);
});
