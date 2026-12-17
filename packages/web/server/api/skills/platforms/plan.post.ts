import { skillPlatformIdSchema } from '@askx/module-skills/skill-types'
import { z } from 'zod'
import { skillsManager, throwSkillsApiError } from '../../../utils/skills.js'

const layoutSchema = z.enum([
    'flat-with-local-subdir',
    'single-skill-root',
    'auto-root-or-children',
])

const requestSchema = z.discriminatedUnion('action', [
    z.object({
        action: z.literal('upsert'),
        id: skillPlatformIdSchema.optional(),
        name: z.string().trim().min(1).max(80),
        skillsDir: z.string().trim().min(1),
        layout: layoutSchema.optional(),
    }),
    z.object({
        action: z.enum(['remove', 'reset-override']),
        platformId: skillPlatformIdSchema,
    }),
    z.object({
        action: z.literal('import'),
        entries: z.array(z.object({
            id: skillPlatformIdSchema.optional(),
            name: z.string().trim().min(1).max(80),
            skillsDir: z.string().trim().min(1),
            layout: layoutSchema.optional(),
        })).min(1).max(50),
    }),
])

/** 生成用户平台新增、编辑、移除或批量导入确认计划。 */
export default defineEventHandler(async event => {
    try {
        const input = requestSchema.parse(await readBody(event))
        if (input.action === 'upsert') {
            return await skillsManager.planUpsertPlatform({
                ...(input.id ? { id: input.id } : {}),
                name: input.name,
                skillsDir: input.skillsDir,
                ...(input.layout ? { layout: input.layout } : {}),
            })
        }
        if (input.action === 'import') {
            return await skillsManager.planImportPlatforms(
                input.entries.map(entry => ({
                    ...(entry.id ? { id: entry.id } : {}),
                    name: entry.name,
                    skillsDir: entry.skillsDir,
                    ...(entry.layout ? { layout: entry.layout } : {}),
                })),
            )
        }
        return await skillsManager.planRemovePlatform(input.platformId)
    }
    catch (error) {
        throwSkillsApiError(error)
    }
})
