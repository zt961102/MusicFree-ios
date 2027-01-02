import { isQualityBelow, mediaKey, QUALITY_KEYS } from '@/utils/media';
import { filePathKey } from '@/utils/path';

import { resolveDownloadDir } from '../downloadPath';

import {
    audioDetails,
    invalidAudio,
    isTemporary,
    listFiles,
    readAnchoredFile,
    unchanged,
} from './files';
import { getDownloadedEntries } from './store';

import type { DownloadedLibrary } from '.';
import type { DiskFile } from './files';
import type { DownloadRegistry } from '../transfer/registry';
import type { ActiveDownloadRecord } from '../transfer/types';
import type { DownloadDeps } from '../types';
import type { QualityKey } from '@/types';

type ReuseCheck = (
    record: ActiveDownloadRecord,
) => Promise<
    | { reused: true }
    | { failure: 'unknown' }
    | { ownedQuality: QualityKey }
    | undefined
>;

interface Candidate extends DiskFile {
    key?: string;
    quality?: QualityKey;
}

async function inspect(file: DiskFile): Promise<Candidate> {
    const tags = await audioDetails(file).catch(() => undefined);
    return {
        ...file,
        key: tags?.identity ? mediaKey(tags.identity) : undefined,
        quality: tags?.duration ? tags.quality : undefined,
    };
}

/** 批量下载共用按歌曲身份建立的索引。仅对没有下载记录的文件读标签，改名不影响识别。 */
function createReuseCheck(
    deps: DownloadDeps,
    registry: DownloadRegistry,
    downloaded: DownloadedLibrary,
): ReuseCheck {
    let cached:
        | { dir: string; at: number; index: ReturnType<typeof buildIndex> }
        | undefined;
    let previous = new Map<string, Candidate>();

    async function buildIndex(dir: string) {
        const { files } = await listFiles(dir);
        const owned = new Set(
            [...getDownloadedEntries().values()].map(e =>
                filePathKey(e.file.path),
            ),
        );
        const byPath = new Map<string, Candidate>();
        const bySong = new Map<string, Candidate[]>();
        for (const file of files) {
            const pathKey = filePathKey(file.path);
            if (!file.size || isTemporary(file) || owned.has(pathKey)) continue;
            let candidate = previous.get(pathKey);
            if (
                !candidate ||
                candidate.modified !== file.modified ||
                candidate.size !== file.size
            ) {
                candidate = await inspect(file);
            }
            byPath.set(pathKey, candidate);
            if (!candidate.key) continue;
            const group = bySong.get(candidate.key);
            if (group) group.push(candidate);
            else bySong.set(candidate.key, [candidate]);
        }
        previous = byPath;
        return { byPath, bySong };
    }

    return async (record: ActiveDownloadRecord) => {
        // 续传保留原任务的断点和目标目录。已有记录时沿用原来的升级路径。
        if (record.transfer || downloaded.get(record.item)) return undefined;
        const dir = resolveDownloadDir(deps.config);
        if (!cached || cached.dir !== dir || Date.now() - cached.at > 10000) {
            cached = { dir, at: Date.now(), index: buildIndex(dir) };
        }
        const { byPath, bySong } = await cached.index;
        const choices = new Map<Candidate, QualityKey>();
        for (const file of bySong.get(record.mediaKey) ?? []) {
            if (file.quality) choices.set(file, file.quality);
        }
        // 「仅移除记录」后旧下载锚点仍在。优先使用原先记下的实际音质。
        for (const anchor of deps.mediaMeta.getLocalFiles(record.item)) {
            if (!anchor.quality) continue;
            let file = byPath.get(filePathKey(anchor.path));
            if (!file) {
                const disk = await readAnchoredFile(dir, anchor.path).catch(
                    () => undefined,
                );
                if (!disk) continue;
                file = await inspect(disk);
            }
            if (!file.key || file.key === record.mediaKey)
                choices.set(file, anchor.quality);
        }
        const ordered = [...choices].sort(
            ([, a], [, b]) => QUALITY_KEYS.indexOf(b) - QUALITY_KEYS.indexOf(a),
        );
        for (const [file, quality] of ordered) {
            try {
                if (!(await unchanged(file)) || (await invalidAudio(file)))
                    continue;
            } catch {
                // 一份缓存中的文件已经消失或无法读取，继续核验其余副本。
                continue;
            }
            if (registry.get(record.mediaKey) !== record) return undefined;
            if (
                dir !== resolveDownloadDir(deps.config) ||
                downloaded.get(record.item)
            )
                return undefined;
            // 本地已有低档时只允许向上升级，避免音源回退又下出同一档。
            if (isQualityBelow(quality, record.requestedQuality))
                return { ownedQuality: quality };
            const saved = downloaded.recordFile({
                item: record.item,
                file: {
                    path: file.path,
                    sizeBytes: file.size,
                    extension: file.extension,
                    completedAt: file.modified || Date.now(),
                    resolvedQuality: quality,
                },
            });
            if (!saved || !registry.remove(record.mediaKey))
                return { failure: 'unknown' };
            return { reused: true };
        }
        return undefined;
    };
}

export { createReuseCheck };
export type { ReuseCheck };
