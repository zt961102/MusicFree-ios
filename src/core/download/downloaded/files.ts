import { hash, read, readDir, stat } from '@dr.pogodin/react-native-fs';

import { readTags } from '@/infra/audioTags';
import { parseEmbeddedIdentity } from '@/utils/embeddedIdentity';
import {
    filePathKey,
    isSameFilePath,
    isUnderDir,
    stripFileScheme,
} from '@/utils/path';

import type { MusicItem, QualityKey } from '@/types';

interface DiskFile {
    path: string;
    size: number;
    modified: number;
    extension: string;
}

interface AudioDetails {
    identity?: MusicItem;
    title: string;
    artist: string;
    album: string;
    duration: number;
    bitrate: number;
    quality?: QualityKey;
}

const AUDIO = /\.(mp3|flac|m4a|m4b|aac|wav|ogg|ape|wma|opus|alac|aif|aiff)$/i;
const PART = /^[a-f0-9]{64}\.part$/;
const TAG_TEMP = /^\..+\.[a-z0-9]+\.dltag\.\d+\.tmp$/i;
const STALE_MS = 24 * 60 * 60 * 1000;

function isTemporary(file: DiskFile) {
    const name = file.path.slice(file.path.lastIndexOf('/') + 1);
    return (
        (PART.test(name) || TAG_TEMP.test(name)) &&
        file.modified > 0 &&
        Date.now() - file.modified >= STALE_MS
    );
}

/** 只接受本层的直属子项。无法列出的子目录不参与「文件已消失」的判断。 */
async function listFiles(root: string, signal?: AbortSignal) {
    if (!root.startsWith('/') || root === '/' || /\/\.{1,2}(\/|$)/.test(root))
        throw new Error('Invalid download directory');
    const files: DiskFile[] = [];
    const folders = new Set<string>();
    const pending = [root];
    const seen = new Set<string>();
    let skipped = 0;
    while (pending.length) {
        if (signal?.aborted) throw new Error('Cancelled');
        const dir = pending.pop()!;
        const entries = await readDir(dir).catch(error => {
            if (dir === root) throw error;
            skipped++;
            return null;
        });
        if (!entries) continue;
        folders.add(filePathKey(dir));
        for (const entry of entries) {
            const { name, path, size } = entry;
            if (
                !name ||
                name === '.' ||
                name === '..' ||
                name.includes('/') ||
                !isSameFilePath(path, dir + '/' + name) ||
                seen.has(filePathKey(path))
            )
                continue;
            seen.add(filePathKey(path));
            if (entry.isDirectory()) {
                pending.push(path);
                continue;
            }
            if (!entry.isFile() || !Number.isSafeInteger(size) || size < 0)
                continue;
            const file = {
                path,
                size,
                modified: entry.mtime?.getTime() ?? 0,
                extension: name.slice(name.lastIndexOf('.') + 1).toLowerCase(),
            };
            if (AUDIO.test(name) || isTemporary(file)) files.push(file);
        }
    }
    return { files, folders, skipped };
}

/** 建立索引后刚下载或刚移除记录的文件，只复查原下载目录内的音频。 */
async function readAnchoredFile(
    root: string,
    stored: string,
): Promise<DiskFile | undefined> {
    const path = stripFileScheme(stored);
    if (
        !isUnderDir(path, root) ||
        /\/\.{1,2}(\/|$)/.test(path) ||
        !AUDIO.test(path)
    )
        return;
    const info = await stat(path);
    if (!info.isFile() || !Number.isSafeInteger(info.size) || info.size <= 0)
        return;
    return {
        path,
        size: info.size,
        modified: info.mtime.getTime(),
        extension: path.slice(path.lastIndexOf('.') + 1).toLowerCase(),
    };
}

async function unchanged(file: DiskFile): Promise<boolean> {
    const now = await stat(file.path);
    // Android 的 stat 只有秒精度，内容另以全文件摘要复核。
    return (
        now.isFile() &&
        now.size === file.size &&
        Math.floor(now.mtime.getTime() / 1000) ===
            Math.floor(file.modified / 1000)
    );
}

async function digest(path: string) {
    const value = await hash(path, 'sha256');
    if (!/^[a-f0-9]{64}$/i.test(value)) throw new Error('Invalid digest');
    return value;
}

/** 只认空文件和明确的错误响应。格式不支持、无标签或暂时读不到都不能据此删歌。 */
async function invalidAudio(file: DiskFile) {
    if (!file.size) return true;
    const head = await read(file.path, Math.min(file.size, 512), 0, 'ascii');
    return /^\s*(?:<!doctype html\b|<html\b|<Error>|\{\s*"(?:error|error_code|code)"\s*:)/i.test(
        head,
    );
}

async function audioDetails(file: DiskFile): Promise<AudioDetails> {
    const tags = await readTags(file.path);
    const field = (name: string) => tags.fields[name]?.[0]?.trim() ?? '';
    const bitrate = tags.bitrateKbps;
    const lossless = ['flac', 'ape', 'alac'].includes(file.extension);
    return {
        identity: parseEmbeddedIdentity(field('MF_MUSICITEM')),
        title: field('TITLE'),
        artist: field('ARTIST'),
        album: field('ALBUM'),
        duration: tags.durationMs,
        bitrate,
        quality: lossless
            ? 'super'
            : bitrate >= 256
            ? 'high'
            : bitrate >= 112
            ? 'standard'
            : bitrate > 0
            ? 'low'
            : undefined,
    };
}

export {
    audioDetails,
    digest,
    invalidAudio,
    isTemporary,
    listFiles,
    readAnchoredFile,
    unchanged,
};
export type { AudioDetails, DiskFile };
