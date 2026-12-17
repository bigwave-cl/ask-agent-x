import { skillsManager, throwSkillsApiError } from '../../utils/skills.js'

/** 读取内置与用户自定义全部 Agent 平台的只读状态列表。 */
export default defineEventHandler(async () => {
    try {
        return await skillsManager.listPlatforms()
    }
    catch (error) {
        throwSkillsApiError(error)
    }
})
