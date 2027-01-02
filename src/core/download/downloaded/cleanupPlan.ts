import { exists as existsOnDisk } from '@dr.pogodin/react-native-fs';

import { mediaKey, QUALITY_KEYS } from '@/utils/media';
import { filePathKey } from '@/utils/path';

import {
    audioDetails,
    digest,
    invalidAudio,
    isTemporary,
    listFiles,
} from './files';

import type { AudioDetails, DiskFile } from './files';
import type { DownloadedEntry } from './types';
import type { QualityKey } from '@/types';

interface InspectedFile extends DiskFile {
    owners: DownloadedEntry[];
    tags?: AudioDetails;
    quality?: QualityKey;
    checksum?: string;
}

interface CleanupItem {
    kind: 'duplicate' | 'quality' | 'invalid' | 'temporary' | 'missing';
    file: InspectedFile;
    keep?: InspectedFile;
}

function groupBy<T>(items: T[], keyOf: (item: T) => string) {
    const groups = new Map<string, T[]>();
    for (const item of items) {
        const key = keyOf(item);
        if (!key) continue;
        const group = groups.get(key);
        if (group) group.push(item);
        else groups.set(key, [item]);
    }
    return groups;
}

function identity(file: InspectedFile) {
    const { tags, owners } = file;
    if (!tags || tags.duration <= 0 || !file.quality) return '';
    // 同名不等同曲。优先用下载身份；普通音频需标签完整，且后面还要核对时长。
    const ref = tags.identity ?? owners[0]?.item;
    if (ref) return mediaKey(ref);
    if (!tags.title || !tags.artist || !tags.album) return '';
    return JSON.stringify([tags.title, tags.artist, tags.album]);
}

function qualityRank(file: InspectedFile) {
    return file.quality ? QUALITY_KEYS.indexOf(file.quality) : -1;
}

async function fingerprint(file: InspectedFile) {
    file.checksum ??= await digest(file.path);
    return file.checksum;
}

async function scanFiles(
    root: string,
    entries: DownloadedEntry[],
    protectedFile: (file: InspectedFile) => boolean,
    signal: AbortSignal,
) {
    const inventory = await listFiles(root, signal);
    const byPath = groupBy(entries, entry => filePathKey(entry.file.path));
    const items: CleanupItem[] = [];
    const songs: InspectedFile[] = [];
    let skipped = inventory.skipped;
    const check = () => {
        if (signal.aborted) throw new Error('Cancelled');
    };
    for (const disk of inventory.files) {
        check();
        const key = filePathKey(disk.path);
        const file: InspectedFile = { ...disk, owners: byPath.get(key) ?? [] };
        byPath.delete(key);
        if (protectedFile(file)) continue;
        if (isTemporary(file)) {
            if (!file.owners.length) items.push({ kind: 'temporary', file });
            continue;
        }
        if (file.size) {
            file.tags = await audioDetails(file).catch(() => undefined);
            if (protectedFile(file)) continue;
        }
        try {
            if (!file.tags?.duration && (await invalidAudio(file))) {
                items.push({ kind: 'invalid', file });
                continue;
            }
        } catch {
            skipped++;
            continue;
        }
        file.quality =
            file.owners[0]?.file.resolvedQuality ?? file.tags?.quality;
        songs.push(file);
    }
    for (const owners of byPath.values()) {
        const { path, extension } = owners[0]!.file;
        const parent = filePathKey(path.slice(0, path.lastIndexOf('/')));
        if (!inventory.folders.has(parent)) continue;
        const file = { path, owners, extension, size: 0, modified: 0 };
        if (!protectedFile(file) && !(await existsOnDisk(path)))
            items.push({ kind: 'missing', file });
    }

    // 先按大小分桶，只有可能相同的文件才读完整内容。优先保留下载库当前在用的路径。
    const removed = new Set<InspectedFile>();
    for (const sameSize of groupBy(songs, f => String(f.size)).values()) {
        if (sameSize.length < 2) continue;
        for (const file of sameSize) {
            check();
            await fingerprint(file).catch(() => {
                skipped++;
            });
        }
        for (const copies of groupBy(
            sameSize,
            f => f.checksum ?? '',
        ).values()) {
            copies.sort(
                (a, b) =>
                    b.owners.length - a.owners.length ||
                    a.path.length - b.path.length ||
                    a.path.localeCompare(b.path),
            );
            const [keep, ...extras] = copies;
            for (const file of extras) {
                items.push({ kind: 'duplicate', file, keep });
                removed.add(file);
            }
        }
    }

    const unique = songs.filter(file => !removed.has(file));
    for (const group of groupBy(unique, identity).values()) {
        if (group.length < 2) continue;
        group.sort(
            (a, b) =>
                qualityRank(b) - qualityRank(a) ||
                b.tags!.bitrate - a.tags!.bitrate,
        );
        const [keep, ...rest] = group;
        if (!keep) continue;
        for (const file of rest) {
            check();
            const best = keep.tags!;
            const other = file.tags!;
            if (Math.abs(best.duration - other.duration) > 2000) continue;
            if (
                qualityRank(keep) === qualityRank(file) &&
                (keep.extension !== file.extension ||
                    !other.bitrate ||
                    best.bitrate < other.bitrate * 1.2)
            )
                continue;
            try {
                if ((await fingerprint(keep)) !== (await fingerprint(file)))
                    items.push({ kind: 'quality', file, keep });
            } catch {
                skipped++;
            }
        }
    }
    return { root, items, skipped };
}

export { scanFiles };
export type { CleanupItem, InspectedFile };
