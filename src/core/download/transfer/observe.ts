import { withTimeout } from '@/infra/timer';
import { downloadEngine, DownloadState } from '@/native/downloadEngine';

import { setDownloadProgress } from './store';

import type {
    ActiveDownload,
    DownloadCompleteEvent,
    DownloadPausedEvent,
    DownloadProgressEvent,
} from '@/native/downloadEngine';

interface TransferHandlers {
    runningKey: (taskId: string, attemptId: number) => string | undefined;
    complete: (event: DownloadCompleteEvent) => void;
    paused: (event: DownloadPausedEvent) => void;
    lost: (taskId: string, attemptId: number) => void;
}

// 正常进度每 500ms 一次。长时间没收到事件才读原生快照，前后台切换后也能恢复。
const QUIET_MS = 4000;

function observeTransfers(handlers: TransferHandlers) {
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const { runningKey, complete, paused, lost } = handlers;

    function stop(id: string) {
        clearTimeout(timers.get(id));
        timers.delete(id);
    }

    function watch(taskId: string, attemptId: number, missing = false) {
        if (!runningKey(taskId, attemptId)) return;
        stop(taskId);
        const timer = setTimeout(async () => {
            // 每次 await 后既检查代次，也检查期间是否已被更新的进度事件取代。
            const live = () =>
                timers.get(taskId) === timer && runningKey(taskId, attemptId);
            if (!live()) return;
            try {
                const active = await withTimeout(
                    downloadEngine.getActiveTasks(),
                    QUIET_MS,
                    { runInBackground: false },
                );
                if (!live()) return;
                const task = active.find(a => a.taskId === taskId);
                if (task) {
                    if (task.attemptId === attemptId) snapshot(task);
                    else watch(taskId, attemptId); // 旧代快照不能让当前代停止检查
                    return;
                }
                const receipts = await withTimeout(
                    downloadEngine.getUnackedCompletions(),
                    QUIET_MS,
                    { runInBackground: false },
                );
                if (!live()) return;
                const receipt = receipts.find(
                    r => r.taskId === taskId && r.contentKey === taskId,
                );
                // 原生先移出活动表再写回执，连续两次都找不到才算丢失。
                if (receipt) complete({ ...receipt, attemptId });
                else if (missing) lost(taskId, attemptId);
                else watch(taskId, attemptId, true);
            } catch {
                // 查询失败不能推断传输已失败，仍有可能在写文件。
                if (live()) watch(taskId, attemptId);
            }
        }, QUIET_MS);
        timers.set(taskId, timer);
    }

    function progress({
        taskId,
        attemptId,
        downloadedBytes,
        totalBytes,
    }: DownloadProgressEvent) {
        const key = runningKey(taskId, attemptId);
        if (!key) return;
        setDownloadProgress(key, { downloadedBytes, totalBytes });
        watch(taskId, attemptId);
    }

    function snapshot(task: ActiveDownload) {
        if (task.state === DownloadState.Paused) paused(task);
        else progress(task);
    }

    downloadEngine.onBegin(e => progress({ ...e, downloadedBytes: 0 }));
    downloadEngine.onProgress(progress);
    downloadEngine.onComplete(complete);
    downloadEngine.onPaused(paused);
    return { watch, stop, snapshot };
}

export { observeTransfers };
