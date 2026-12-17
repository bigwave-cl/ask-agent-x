import { skillPlatformIdSchema } from '@askx/module-skills/skill-types'
import { z } from 'zod'
import { skillsManager, throwSkillsApiError } from '../../utils/skills.js'

const requestSchema = z.object({
    platforms: z.array(skillPlatformIdSchema),
})

/** 按选中平台列表执行只读扫描。 */
export default defineEventHandler(async event => {
    try {
        const input = requestSchema.parse(await readBody(event))
        return await skillsManager.scan(input.platforms)
    }
    catch (error) {
        throwSkillsApiError(error)
    }
})
