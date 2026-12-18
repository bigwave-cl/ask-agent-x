import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseSelectedLocalPath, resolveDefaultPickerDirectory } from './localPathPicker.js'

const createdDirs: string[] = []

afterEach(() => {
    for (const dir of createdDirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true })
    }
})

function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'askx-path-picker-'))
    createdDirs.push(dir)
    return dir
}

describe('parseSelectedLocalPath', () => {
    it('解析并规范化绝对路径', () => {
        expect(parseSelectedLocalPath('"/Users/demo/.codex/../.codex/auth.json"')).toBe('/Users/demo/.codex/auth.json')
    })

    it('空输出或 null 返回 null', () => {
        expect(parseSelectedLocalPath('')).toBeNull()
        expect(parseSelectedLocalPath('null')).toBeNull()
    })

    it('拒绝相对路径与非法类型', () => {
        expect(() => parseSelectedLocalPath('".codex/auth.json"')).toThrow('无效路径')
        expect(() => parseSelectedLocalPath('["/tmp/a"]')).toThrow('无效路径')
    })
})

describe('resolveDefaultPickerDirectory', () => {
    it('已有目录直接返回自身，已有文件返回其父目录', () => {
        const root = makeTempDir()
        const codexDir = join(root, '.codex')
        const authFile = join(codexDir, 'auth.json')
        mkdirSync(codexDir, { recursive: true })
        writeFileSync(authFile, '{}', 'utf8')

        expect(resolveDefaultPickerDirectory(codexDir, root)).toBe(codexDir)
        expect(resolveDefaultPickerDirectory(authFile, root)).toBe(codexDir)
    })

    it('支持 ~ 前缀展开及未创建末级目录向上回溯', () => {
        const fakeHome = makeTempDir()
        const askxDir = join(fakeHome, '.askx')
        mkdirSync(askxDir, { recursive: true })

        expect(resolveDefaultPickerDirectory('~/.askx/bridge/codex-home', fakeHome)).toBe(askxDir)
        expect(resolveDefaultPickerDirectory('~/.codex/config.toml', fakeHome)).toBe(fakeHome)
    })

    it('空白或相对路径返回 undefined', () => {
        const root = makeTempDir()
        expect(resolveDefaultPickerDirectory('   ', root)).toBeUndefined()
        expect(resolveDefaultPickerDirectory('relative/path', root)).toBeUndefined()
    })
})
