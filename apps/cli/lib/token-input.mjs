import fs from 'node:fs';
import { UsageError } from './client.mjs';

/** Accept one line ending from pipes/files, never trim or normalize a token. */
export async function readLoginToken(args) {
  const sources = ['token', 'token-stdin', 'token-file'].filter((name) => args[name] !== undefined && args[name] !== false);
  if (sources.length !== 1) throw new UsageError('Genau eine Tokenquelle verwenden: --token, --token-stdin oder --token-file');
  let token = args.token;
  if (sources[0] === 'token-file') {
    let fd;
    try {
      const info = fs.lstatSync(args['token-file']);
      if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) || info.size > 128 || (process.getuid && info.uid !== process.getuid())) throw new Error('unsafe');
      fd = fs.openSync(args['token-file'], fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const opened = fs.fstatSync(fd);
      if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino || (opened.mode & 0o077) || opened.size > 128) throw new Error('unsafe');
      const buffer = Buffer.alloc(129);
      const count = fs.readSync(fd, buffer, 0, buffer.length, 0);
      token = buffer.subarray(0, count).toString('utf8');
    } catch { throw new UsageError('--token-file muss eine eigene private reguläre Datei sein, ohne Symlink und ohne Gruppen-/Fremdrechte'); }
    finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  if (sources[0] === 'token-stdin') {
    if (process.stdin.isTTY) throw new UsageError('--token-stdin benötigt eine Pipe, keine interaktive Eingabe');
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      if (size > 128) throw new UsageError('Tokeneingabe ist zu lang');
      chunks.push(chunk);
    }
    token = Buffer.concat(chunks).toString('utf8');
  }
  if (sources[0] !== 'token' && typeof token === 'string') token = token.replace(/\r?\n$/, '');
  if (typeof token !== 'string' || token.length !== 51 || !/^va_[a-f0-9]{48}$/.test(token)) throw new UsageError('Token muss exakt va_ gefolgt von 48 kleinen Hex-Zeichen enthalten');
  return token;
}
