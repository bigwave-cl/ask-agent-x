import { z } from 'zod'

/** 开放的 Agent 平台标识校验规则（支持内置及用户自定义 slug）。 */
export const platformIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, '平台标识只能包含小写字母、数字和连字符，长度 1-40。')
