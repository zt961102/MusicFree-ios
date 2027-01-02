import { stat } from '@dr.pogodin/react-native-fs';

import { getIosSandboxDocumentsDir } from '@/infra/iosSandbox';
import { defaultDownloadDir } from '@/infra/paths';
import { withTimeout } from '@/infra/timer';
import { isUnderDir, stripTrailingSlash } from '@/utils/path';

import type { DownloadedLibrary } from './downloaded';
import type { DownloadRegistry } from './transfer/registry';
import type { ILocalMusic } from '@/core/localMusic';

/**
 * 旧版在嵌套沙盒里写完下载记录后误判失败，重启又可能已确认掉原生回执。
 * 只补录这次入队后完成的同音质文件。移出失败队列即完成，下次启动不再处理。
 */
async function recoverLegacyIosDownloads(
    registry: DownloadRegistry,
    downloaded: DownloadedLibrary,
    localMusic: ILocalMusic,
): Promise<void> {
    const docs = stripTrailingSlash(getIosSandboxDocumentsDir());
    if (!docs.includes('/Documents/')) return;

    for (const record of registry.list()) {
        const { item, mediaKey, transfer } = record;
        if (
            record.state !== 'failed' ||
            record.failure !== 'unknown' ||
            record.enqueuedAt <= 0 ||
            !transfer ||
            transfer.destDir !== defaultDownloadDir
        ) {
            continue;
        }
        const file = downloaded.get(item)?.file;
        if (
            !file ||
            file.completedAt < record.enqueuedAt ||
            file.resolvedQuality !== transfer.resolvedQuality ||
            !isUnderDir(file.path, defaultDownloadDir)
        ) {
            continue;
        }
        const disk = await withTimeout(stat(file.path), 5000, {
            runInBackground: false,
        }).catch(() => undefined);
        // 查盘期间用户可能重试、取消任务或清空了已下载歌曲。
        if (
            !disk?.isFile() ||
            disk.size <= 0 ||
            disk.size !== file.sizeBytes ||
            registry.get(mediaKey) !== record ||
            downloaded.get(item)?.file.path !== file.path
        ) {
            continue;
        }
        if (!downloaded.recordFile({ item, file })) continue;
        localMusic.addFile({
            item,
            path: file.path,
            sizeBytes: file.sizeBytes,
            addedAt: file.completedAt,
        });
        registry.remove(mediaKey);
    }
}

export { recoverLegacyIosDownloads };
