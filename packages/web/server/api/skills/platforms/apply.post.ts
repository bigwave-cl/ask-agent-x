import { platformMutationPlanSchema } from '@askx/module-skills/platform-config-manager'
import { z } from 'zod'
import { skillsManager, throwSkillsApiError } from '../../../utils/skills.js'

const requestSchema = z.object({
    plan: platformMutationPlanSchema,
    consent: z.object({
        planHash: z.string().min(1),
        confirmedAt: z.string().datetime(),
    }),
})

/** 应用经过确认的平台配置变更计划。 */
export default defineEventHandler(async event => {
    try {
        const input = requestSchema.parse(await readBody(event))
        return await skillsManager.applyPlatformMutation(input.plan, input.consent)
    }
    catch (error) {
        throwSkillsApiError(error)
    }
})
