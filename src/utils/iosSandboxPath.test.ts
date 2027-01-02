import { reanchorIosSandboxPath, reanchorIosSandboxUri } from './path';

const oldHost =
    '/private/var/mobile/Containers/Data/Application/11111111-2222-3333-4444-555555555555/Documents';
const host =
    '/var/mobile/Containers/Data/Application/AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE/Documents';
const guest = '/Data/Application/Guest/Documents';
const docs = host + guest;
const song = '/download/样本 #100%.wav';

describe('iOS 嵌套沙盒的 Documents 路径', () => {
    it('当前目录及其文件反复读写都不再拼接内层目录', () => {
        expect(reanchorIosSandboxPath(docs, docs)).toBe(docs);
        const path = docs + song;
        const saved = reanchorIosSandboxPath(path, docs);
        expect(saved).toBe(path);
        expect(reanchorIosSandboxPath(saved, docs)).toBe(path);
    });

    it('重签后恢复旧记录和重复拼接过的下载目录', () => {
        for (const prefix of [
            oldHost,
            oldHost + guest,
            oldHost + guest.repeat(3),
        ]) {
            expect(reanchorIosSandboxPath(prefix + song, docs)).toBe(
                docs + song,
            );
        }
    });

    it('只认完整的内层目录，保留相似目录和用户目录里的 Documents', () => {
        const suffix = guest + 'Backup/album/Documents/a.mp3';
        expect(reanchorIosSandboxPath(oldHost + guest + suffix, docs)).toBe(
            docs + suffix,
        );
        expect(reanchorIosSandboxPath(host + guest + song, host)).toBe(
            host + guest + song,
        );
    });

    it('file URI 保留编码、查询参数和片段，内层目录只编码一次', () => {
        const nested = '/Data/Application/我的 Guest/Documents';
        const encoded =
            '/Data/Application/%E6%88%91%E7%9A%84%20Guest/Documents';
        const suffix = '/download/a%20%23100%25.wav?v=2#part';
        const uri = `file://${oldHost}${encoded}${encoded}${suffix}`;
        const expected = `file://${host}${encoded}${suffix}`;
        expect(reanchorIosSandboxUri(uri, host + nested)).toBe(expected);
        expect(reanchorIosSandboxUri(expected, host + nested)).toBe(expected);
    });
});
