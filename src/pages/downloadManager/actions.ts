import { showToast } from '@/components/overlay';
import { download } from '@/core/download';
import { localMusic } from '@/core/localMusic';
import { t } from '@/i18n';
import { showActionSheetPanel } from '@/widgets/overlays/ActionSheetPanel';
import { showConfirmDialog } from '@/widgets/overlays/ConfirmDialog';
import { showDownloadCleanup } from '@/widgets/overlays/DownloadCleanupPanel';

import type { DownloadedEntry, DownloadSummary } from '@/core/download';

/**
 * 下载页的全局与条目级破坏性操作
 *
 * 放在页面辅助文件而非组件里：这些都是事件处理，不需要 React 上下文——
 * i18n 有模块级 `t`，overlay 走命令式 `show*`
 */

/**
 * 溢出菜单：按当前队列状态给出可用的全局操作
 *
 * 取消任务和删除已完成文件是两个互不影响的操作。
 */
export function showDownloadOverflowMenu(
    summary: DownloadSummary,
    completed: readonly DownloadedEntry[],
): void {
    const items = [];
    if (summary.downloading > 0) {
        items.push({
            icon: 'pause' as const,
            label: t('downloadManager.pauseAll'),
            onPress: () => download.pauseAll(),
        });
    }
    // 还有在下的就不给「全部继续」：那时它要么无事可做，要么语义含混
    if (summary.downloading === 0 && summary.paused > 0) {
        items.push({
            icon: 'play' as const,
            label: t('downloadManager.resumeAll'),
            onPress: () => download.resumeAll(),
        });
    }
    items.push({
        icon: 'copy' as const,
        label: t('downloadCleanupPanel.title'),
        onPress: () => showDownloadCleanup(),
    });
    if (summary.inProgress + summary.failed > 0) {
        items.push({
            icon: 'trash-2' as const,
            label: t('downloadManager.cancelAll'),
            danger: true,
            separatorBefore: items.length > 0,
            onPress: confirmCancelAll,
        });
    }
    if (completed.length > 0) {
        items.push({
            icon: 'trash-2' as const,
            label: t('downloadManager.clearCompleted'),
            danger: true,
            separatorBefore: items.length > 0,
            onPress: () => confirmClearCompleted(completed),
        });
    }
    showActionSheetPanel({ items });
}

let clearing = false;

async function confirmClearCompleted(entries: readonly DownloadedEntry[]) {
    if (clearing) return;
    clearing = true;
    try {
        const ok = await showConfirmDialog({
            title: t('downloadManager.clearCompletedConfirm.title'),
            message: t('downloadManager.clearCompletedConfirm.message', {
                count: entries.length,
            }),
            confirmText: t('common.delete'),
            danger: true,
        });
        if (!ok) return;
        if ((await localMusic.requestFileWriteAccess()) !== 'granted') {
            showToast(t('downloadManager.failure.permission'), {
                type: 'error',
            });
            return;
        }
        // 只删确认时仍匹配的那份下载，不按歌曲身份反查其他副本，也不扫描目录。
        const targets = entries.filter(({ item, file }) => {
            const latest = download.getDownloaded(item)?.file;
            return (
                latest?.path === file.path &&
                latest.completedAt === file.completedAt
            );
        });
        if (!targets.length) return;
        const report = await localMusic.deleteFilesAt(
            targets.map(entry => entry.file.path),
        );
        if (report.failed > 0) {
            showToast(
                t('downloadManager.clearFailed', { count: report.failed }),
                {
                    type: 'error',
                },
            );
        } else {
            showToast(t('feedback.deleted'), { type: 'success' });
        }
    } catch {
        showToast(t('feedback.operationFailed'), { type: 'error' });
    } finally {
        clearing = false;
    }
}

/** 全部取消不可逆（原生会连断点一起删），故必须过确认 */
function confirmCancelAll(): void {
    showConfirmDialog({
        title: t('downloadManager.cancelAllConfirm.title'),
        message: t('downloadManager.cancelAllConfirm.message'),
        confirmText: t('downloadManager.cancelAll'),
        danger: true,
    })
        .then(ok => {
            if (ok) download.cancelAll();
        })
        .catch(() => undefined);
}
