import { exists, readDir } from '@dr.pogodin/react-native-fs';

import { reanchorIosPath } from '@/infra/iosSandbox';
import { downloadEngine } from '@/native/downloadEngine';
import { mediaKey, uriToLocalPath } from '@/utils/media';
import { filePathKey, isSameFilePath } from '@/utils/path';

import { finalNameOf } from '../transfer/identity';

import { scanFiles } from './cleanupPlan';
import { digest, invalidAudio, isTemporary, unchanged } from './files';
import { getDownloadedEntries, openDownloadedStore } from './store';

import type { DownloadedLibrary } from '.';
import type { CleanupItem, InspectedFile } from './cleanupPlan';
import type { DownloadRegistry } from '../transfer/registry';
import type { ILocalMusic } from '@/core/localMusic';
import type { IMediaMeta } from '@/core/mediaMeta';
import type { ILocalPlaylistTransfer } from '@/core/playlist';
import type { DeepReadonly, MediaRef, MusicItem } from '@/types';

interface CleanupDeps {
    getDir(): string;
    registry: DownloadRegistry;
    downloaded: DownloadedLibrary;
    localMusic: ILocalMusic;
    mediaMeta: IMediaMeta;
    getCurrentMusic(): MusicItem | null;
    getQueue(): readonly MusicItem[];
    playlist: Pick<ILocalPlaylistTransfer, 'snapshotLocalPlaylists'>;
}

type CleanupPreview = Awaited<ReturnType<DownloadCleanup['scan']>>;

function fileUrl(item: DeepReadonly<MusicItem>) {
    if (typeof item.url !== 'string' || !item.url.startsWith('file://')) return;
    try {
        return reanchorIosPath(uriToLocalPath(item.url));
    } catch {
        return reanchorIosPath(item.url.slice('file://'.length));
    }
}

/** 磁盘与下载库都必须能完整读取，不能把一份残缺的记录表当作空库。 */
function entries() {
    const store = openDownloadedStore();
    const records = getDownloadedEntries();
    if (
        !store ||
        store
            .getAllKeys()
            .some(key => !key.startsWith('$') && !records.has(key))
    )
        throw new Error('Incomplete download library');
    return [...records.values()];
}

async function protection({
    registry,
    getCurrentMusic,
    mediaMeta,
}: CleanupDeps) {
    if (!registry.isComplete()) throw new Error('Incomplete download queue');
    const [tasks, receipts] = await Promise.all([
        downloadEngine.getActiveTasks(),
        downloadEngine.getUnackedCompletions(),
    ]);
    const paths = new Set(
        receipts.map(r => filePathKey(reanchorIosPath(r.path))),
    );
    const parts = new Set(tasks.map(t => t.taskId + '.part'));
    const titles = new Set<string>();
    const keys = new Set<string>();
    for (const record of registry.list()) {
        keys.add(record.mediaKey);
        if (record.transfer) parts.add(record.transfer.stagingKey + '.part');
        if (record.state === 'downloading' || record.state === 'pending')
            titles.add(finalNameOf(record.item as MusicItem));
    }
    // 原生仍在收尾且队列里找不到归属时，无法可靠识别刚发布的文件。
    if (tasks.some(t => registry.findByContentKey(t.taskId).kind !== 'found'))
        throw new Error('Untracked transfer');
    const current = getCurrentMusic();
    if (current) {
        keys.add(mediaKey(current));
        const url = fileUrl(current);
        if (url) paths.add(filePathKey(url));
        for (const ref of mediaMeta.getLocalFiles(current))
            paths.add(filePathKey(ref.path));
        const playing = getDownloadedEntries().get(mediaKey(current));
        if (playing) paths.add(filePathKey(playing.file.path));
    }
    return (file: InspectedFile) => {
        const name = file.path.slice(file.path.lastIndexOf('/') + 1);
        const base = name.slice(0, name.lastIndexOf('.'));
        const ref = file.tags?.identity;
        return (
            paths.has(filePathKey(file.path)) ||
            parts.has(name) ||
            titles.has(base) ||
            titles.has(base.replace(/ \(\d+\)$/, '')) ||
            (ref && keys.has(mediaKey(ref))) ||
            file.owners.some(e => keys.has(e.mediaKey))
        );
    };
}

/** 歌单和队列保留原身份。把相应的本地播放路径指向留下的文件，即便下载记录已被移除。 */
async function references(deps: CleanupDeps, selected: CleanupItem[]) {
    const refs = new Map<string, Map<string, MediaRef>>();
    const remember = (path: string, ref: MediaRef) =>
        refs.get(filePathKey(path))?.set(mediaKey(ref), ref);
    for (const { file, keep } of selected) {
        if (!keep) continue;
        refs.set(filePathKey(file.path), new Map());
        if (file.tags?.identity) remember(file.path, file.tags.identity);
        for (const owner of file.owners) remember(file.path, owner.item);
    }
    if (!refs.size) return refs;
    const playlists = await deps.playlist.snapshotLocalPlaylists();
    const seen = new Set<string>();
    for (const item of [
        ...deps.localMusic.getMusicList(),
        ...deps.getQueue(),
        ...playlists.flatMap(p => p.musicList),
    ]) {
        const path = fileUrl(item);
        if (path) remember(path, item);
        const key = mediaKey(item);
        if (seen.has(key)) continue;
        seen.add(key);
        for (const anchor of deps.mediaMeta.getLocalFiles(item))
            remember(anchor.path, item);
    }
    return refs;
}

function stillOwned(file: InspectedFile) {
    const latest = [...getDownloadedEntries().values()].filter(entry =>
        isSameFilePath(entry.file.path, file.path),
    );
    return (
        latest.length === file.owners.length &&
        latest.every(entry => file.owners.includes(entry))
    );
}

async function verify(item: CleanupItem) {
    const { file, keep, kind } = item;
    if (kind === 'missing') {
        const dir = file.path.slice(0, file.path.lastIndexOf('/'));
        return (
            !(await readDir(dir)).some(e =>
                isSameFilePath(e.path, file.path),
            ) && !(await exists(file.path))
        );
    }
    if (kind === 'temporary') return isTemporary(file) && unchanged(file);
    if (kind === 'invalid')
        return (await unchanged(file)) && invalidAudio(file);
    if (!keep || isSameFilePath(file.path, keep.path)) return false;
    return (
        (await digest(keep.path)) === keep.checksum &&
        (await digest(file.path)) === file.checksum &&
        (await unchanged(keep)) &&
        unchanged(file)
    );
}

/** 先保住每一个媒体身份的离线入口，写入或回读失败就保留两份文件。 */
function redirect(
    deps: CleanupDeps,
    file: InspectedFile,
    keep: InspectedFile,
    refs: Map<string, MediaRef>,
) {
    const { mediaMeta, downloaded } = deps;
    for (const { item, file: old } of file.owners) {
        const saved = downloaded.recordFile({
            item,
            file: {
                ...old,
                path: keep.path,
                extension: keep.extension,
                sizeBytes: keep.size,
                resolvedQuality:
                    file.checksum === keep.checksum
                        ? old.resolvedQuality
                        : keep.quality ?? old.resolvedQuality,
            },
        });
        if (!saved || downloaded.get(item)?.file.path !== keep.path)
            return false;
    }
    for (const ref of refs.values()) {
        const anchors = mediaMeta.getLocalFiles(ref);
        const old = anchors.find(a => isSameFilePath(a.path, file.path));
        if (old?.quality) {
            mediaMeta.setDownloadData(ref, {
                path: keep.path,
                quality: keep.quality ?? old.quality,
            });
        } else if (!anchors.some(a => isSameFilePath(a.path, keep.path))) {
            mediaMeta.setLocalPath(ref, keep.path);
        }
        if (
            !mediaMeta
                .getLocalFiles(ref)
                .some(a => isSameFilePath(a.path, keep.path))
        )
            return false;
        mediaMeta.clearLocalFile(ref, file.path);
    }
    return true;
}

class DownloadCleanup {
    readonly #deps: CleanupDeps;
    #running = false;

    constructor(deps: CleanupDeps) {
        this.#deps = deps;
    }

    async scan(signal: AbortSignal) {
        const deps = this.#deps;
        const root = deps.getDir();
        const protectedFile = await protection(deps);
        const plan = await scanFiles(root, entries(), protectedFile, signal);
        // UI 只传勾选的路径，实际操作限定在这次预览里，不能借清理入口删除任意文件。
        return {
            ...plan,
            apply: (paths: ReadonlySet<string>) =>
                this.#apply(
                    root,
                    plan.items.filter(i => paths.has(i.file.path)),
                ),
        };
    }

    async #apply(root: string, selected: CleanupItem[]) {
        if (this.#running) throw new Error('Cleanup in progress');
        this.#running = true;
        let cleaned = 0;
        let bytes = 0;
        try {
            const deps = this.#deps;
            const refs = await references(deps, selected);
            entries();
            for (const item of selected) {
                const { file, keep } = item;
                try {
                    if (deps.getDir() !== root || !(await verify(item)))
                        continue;
                    const busy = await protection(deps);
                    if (
                        deps.getDir() !== root ||
                        busy(file) ||
                        !stillOwned(file) ||
                        (keep && (busy(keep) || !stillOwned(keep)))
                    )
                        continue;
                    if (item.kind === 'missing') {
                        for (const owner of file.owners) {
                            if (!deps.downloaded.forget(owner.item))
                                throw new Error('Record changed');
                            deps.mediaMeta.clearLocalFile(
                                owner.item,
                                file.path,
                            );
                        }
                    } else {
                        const links = refs.get(filePathKey(file.path));
                        if (
                            keep &&
                            (!links || !redirect(deps, file, keep, links))
                        )
                            continue;
                        if (keep && links) {
                            // 同组后续的副本应看到本轮刚更新的记录。若保留项本身也是
                            // 用户选中的低音质版本，继续传递原歌单的播放身份。
                            keep.owners = [
                                ...getDownloadedEntries().values(),
                            ].filter(entry =>
                                isSameFilePath(entry.file.path, keep.path),
                            );
                            const target = refs.get(filePathKey(keep.path));
                            if (target)
                                for (const [key, ref] of links)
                                    target.set(key, ref);
                        }
                        const result = await deps.localMusic.deleteFilesAt([
                            file.path,
                        ]);
                        if (result.deleted !== 1) continue;
                        bytes += file.size;
                    }
                    cleaned++;
                } catch {
                    // 单项核验失败、存储失败或文件变化均计入跳过数，不影响其他项。
                }
            }
            return { cleaned, bytes, skipped: selected.length - cleaned };
        } finally {
            this.#running = false;
        }
    }
}

export { DownloadCleanup };
export type { CleanupPreview, CleanupDeps };
