import { createHash } from 'node:crypto';

export interface FileStat { readonly size: number; readonly mtimeMs: number }
/** 工作区文件系统端口：路径是工作区内的相对路径；文件不存在时 stat/read 返回 null。 */
export interface FileSystemPort {
  list(): Promise<readonly string[]>;
  stat(path: string): Promise<FileStat | null>;
  read(path: string): Promise<string | null>;
}
export interface CachedFile { readonly path: string; readonly size: number; readonly mtimeMs: number; readonly hash: string; readonly symbols: readonly string[] }
export interface CacheSnapshot { readonly savedAt: number; readonly files: readonly CachedFile[] }
/** 持久缓存端口：load 没有缓存时返回 null。 */
export interface CachePort {
  load(): Promise<CacheSnapshot | null>;
  save(snapshot: CacheSnapshot): Promise<void>;
}
/** 解析函数：返回该文件定义的符号名。成本高，调用次数是性能指标。 */
export type Parse = (path: string, text: string) => readonly string[];
export interface IndexOptions {
  readonly fs: FileSystemPort;
  readonly cache: CachePort;
  readonly parse: Parse;
  readonly now: () => number;
  readonly mtimeResolutionMs?: number;
}
export interface IndexStats { readonly ready: boolean; readonly files: number; readonly pending: number; readonly parses: number }

export function hashText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
