import { randomBytes, scryptSync, createCipheriv, createDecipheriv } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

export function codecFor(password, salt = randomBytes(16)) {
  if (salt.length !== 16 || password.length < 12) throw Error('密码至少 12 个字符');
  const key = scryptSync(password, salt, 32, { N: 65536, r: 8, p: 1, maxmem: 128 * 1024 ** 2 });
  return {
    encode(text) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return 'Q4M1.' + Buffer.concat([salt, iv, cipher.getAuthTag(), body]).toString('base64');
    },
    decode(raw) {
      const b = unpack(raw);
      if (!salt.equals(b.subarray(0, 16))) throw Error('请重新解锁');
      const c = createDecipheriv('aes-256-gcm', key, b.subarray(16, 28));
      c.setAuthTag(b.subarray(28, 44));
      return Buffer.concat([c.update(b.subarray(44)), c.final()]).toString('utf8');
    }
  };
}
function unpack(raw) {
  const b = Buffer.from(raw.slice(5), 'base64');
  if (raw !== 'Q4M1.' + b.toString('base64') || b.length < 44) throw Error('文件格式错误');
  return b;
}
export function unlock(file, password, create = false) {
  if (create) {
    const codec = codecFor(password);
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, codec.encode(''), { flag: 'wx', mode: 0o600 });
    return codec;
  }
  const raw = readFileSync(file, 'utf8');
  try {
    const codec = codecFor(password, unpack(raw).subarray(0, 16));
    codec.decode(raw);
    return codec;
  } catch { throw Error('密码错误或记忆文件已损坏'); }
}

export async function askTerminal(label) {
  if (!process.stdin.isTTY) throw Error('请使用交互终端');
  const rl = createInterface({ input: process.stdin, terminal: true, historySize: 0,
    output: new Writable({ write(_chunk, _enc, done) { done(); } }) });
  process.stdout.write(label);
  try { return await rl.question(''); }
  finally { rl.close(); process.stdout.write('\n'); }
}

// Desktop host has no interactive stdin. Keep passwords out of chat and command arguments.
export function desktopUnlock(file) {
  if (process.platform !== 'win32') throw Error('DSH password dialog requires Windows');
  const script = `
    Add-Type -AssemblyName PresentationFramework
    $w = [Windows.Markup.XamlReader]::Parse('<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" Title="Qwen4 Memory | Unlock session" Width="390" Height="155" WindowStartupLocation="CenterScreen" Topmost="True"><StackPanel Margin="16"><PasswordBox Name="Secret" MaxLength="512"/><Button Name="OK" IsDefault="True" Margin="0,12,0,0">Unlock</Button></StackPanel></Window>')
    $w.FindName('OK').Add_Click({$w.DialogResult=$true})
    if (!$w.ShowDialog()) { exit 1 }
    [Console]::Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($w.FindName('Secret').Password)))
  `;
  const exe = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const value = execFileSync(exe, ['-NoProfile','-STA','-NonInteractive','-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout: 120000 });
  return unlock(file, Buffer.from(value.toString(), 'base64').toString());
}
