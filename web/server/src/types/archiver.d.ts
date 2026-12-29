// archiver v8 以 ESM 形式导出命名类 ZipArchive（@types/archiver 仍只声明默认函数导出）
declare module 'archiver' {
  export class ZipArchive {
    constructor(options?: { zlib?: { level?: number } });
    on(event: 'data', listener: (chunk: Buffer) => void): this;
    on(event: 'warning', listener: (error: Error & { code?: string }) => void): this;
    on(event: 'error', listener: (error: Error) => void): this;
    on(event: 'end', listener: () => void): this;
    append(source: Buffer | NodeJS.ReadableStream, options: { name: string }): this;
    finalize(): Promise<void>;
  }
}
