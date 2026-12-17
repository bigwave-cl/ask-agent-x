import { endpointLinkPlanSchema } from '@askx/module-skills/skill-types'
import { z } from 'zod'
import { skillsManager, throwSkillsApiError } from '../../../utils/skills.js'

/** 统一接入端软链应用请求 schema。 */
const requestSchema = z.object({
    plan: endpointLinkPlanSchema,
    consent: z.object({
        planHash: z.string().min(1),
        confirmedAt: z.string().datetime(),
    }),
})

export default defineEventHandler(async event => {
    try {
        const input = requestSchema.parse(await readBody(event))
        return await skillsManager.applyEndpointLink(input.plan, input.consent)
    }
    catch (error) {
        throwSkillsApiError(error)
    }
})
