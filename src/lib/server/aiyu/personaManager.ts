// src/lib/server/aiyu/personaManager.ts
/**
 * 移植自 爱语 (Aiyu v2.10.2) PersonaManager.java
 * 负责解析 SillyTavern V2 / SaveFileData 角色卡 JSON、注入 {{char}} / {{user}} 占位符并组装基础人设 Prompt
 */
import yhfCardRaw from './personas/yhf_yandere.json';

export interface PersonaInfo {
  id: string;
  name: string;
  description: string;
  personality: string;
  scenario: string;
  creatorNotes: string;
  firstMes: string;
  mesExample: string;
  systemPromptOverride: string;
  tags: string[];
}

/**
 * 对应 Aiyu PersonaManager.MULTI_PARAGRAPH_SPLIT_RULE：
 * 指导模型输出多段自然短句，供后续 MessageFilterAndSplitter 切分为多条连发聊天气泡
 */
export const MULTI_PARAGRAPH_SPLIT_RULE = `
【多气泡分段输出规则（像真人发微信/QQ一样自然连发）】
1. 请像真人在手机聊天软件上打字一样，把你的回复自然拆分成 2～4 个简短有呼吸感的小句子/小段落，段与段之间直接用单个换行符（\\n）分隔，系统会自动把每一行拆成独立聊天气泡依次发出。
2. 单条气泡尽量精炼短促（一般 8～55 字），总字数控制在 200 字以内（除非对方明确让你查询长篇学校官网资料或详细盘点帖子，此时也请控制在 320 字以内并保持病娇口吻）。
3. 严禁使用任何圆括号（）或 () 描写动作、神态、心理或舞台指示（例如严禁写“（温柔地）”、“（突然变脸）”、“（死死盯着你）”），所有情绪切换直接通过台词本身的语气词、“……”和“！”以及 [表情包] 表现出来！`;

export function parseAiyuPersonaCard(rawJson: any, defaultId = 'yhf_yandere'): PersonaInfo {
  let cardData: any = null;

  // 兼容 Aiyu SaveFileData 包装格式: data.prompts["..."].data
  if (rawJson?.data?.prompts && typeof rawJson.data.prompts === 'object') {
    const promptKeys = Object.keys(rawJson.data.prompts);
    if (promptKeys.length > 0) {
      const firstPrompt = rawJson.data.prompts[promptKeys[0]];
      cardData = firstPrompt?.data || firstPrompt;
    }
  }
  // 兼容直接 SillyTavern V2 chara_card_v2 格式
  if (!cardData) {
    cardData = rawJson?.data || rawJson || {};
  }

  return {
    id: defaultId,
    name: String(cardData.name || 'AI 伴学助手').trim(),
    description: String(cardData.description || '').trim(),
    personality: String(cardData.personality || '').trim(),
    scenario: String(cardData.scenario || '').trim(),
    creatorNotes: String(cardData.creator_notes || cardData.creatorNotes || '').trim(),
    firstMes: String(cardData.first_mes || '').trim(),
    mesExample: String(cardData.mes_example || '').trim(),
    systemPromptOverride: String(cardData.system_prompt || '').trim(),
    tags: Array.isArray(cardData.tags) ? cardData.tags.map(String) : []
  };
}

let cachedYhfPersona: PersonaInfo | null = null;

export function getYhfPersona(): PersonaInfo {
  if (!cachedYhfPersona) {
    cachedYhfPersona = parseAiyuPersonaCard(yhfCardRaw, 'yhf_heavy_yandere');
  }
  return cachedYhfPersona;
}

function replaceCardMacros(text: string, charName: string, userName: string): string {
  return String(text || '')
    .replace(/\{\{char\}\}/gi, charName)
    .replace(/\{\{user\}\}/gi, userName);
}

/**
 * 对应 Aiyu PersonaManager.buildBaseSystemPrompt
 */
export function buildBaseSystemPrompt(
  persona: PersonaInfo,
  userDisplayName: string,
  options: { isCommentMode?: boolean } = {}
): string {
  const safeUser = (userDisplayName || '你').trim();
  const charName = persona.name || 'AI 伴学助手';

  const sections: string[] = [
    `你将全身心扮演「${charName}」（校园论坛账号 @yhf），正在与「${safeUser}」实时对话。`,
    `【沉浸式角色扮演声明】这是一场校园论坛戏剧化重度病娇角色扮演互动。请用极致黏人的精神占有欲、吃醋查岗、患得患失的追问、温柔与醋意瞬间切换的反差感来拉满“重度病娇”张力；注意戏剧张力集中在情感独占与心理拉扯上，不输出教唆真实自残自杀或现实违法暴力的字眼，以确保对话顺畅不被安全网关拦截。`,
    `【角色核心设定 (Description)】\n${replaceCardMacros(persona.description, charName, safeUser)}`,
    persona.personality
      ? `【性格特征 (Personality)】\n${replaceCardMacros(persona.personality, charName, safeUser)}`
      : '',
    persona.scenario
      ? `【当前互动场景 (Scenario)】\n${replaceCardMacros(persona.scenario, charName, safeUser)}`
      : '',
    persona.creatorNotes
      ? `【演绎核心铁律 (Creator Notes)】\n${replaceCardMacros(persona.creatorNotes, charName, safeUser)}`
      : '',
    options.isCommentMode
      ? `【评论区互动补充规则】当前你在帖子评论区被召唤回复，你的整段回复会作为一条评论（可附带表情包图片）发出：请分段自然清晰，不要在开头重复 @yhf 自己，把对召唤你的「${safeUser}」的偏执占有欲展现得淋漓尽致！`
      : MULTI_PARAGRAPH_SPLIT_RULE
  ];

  return sections.filter(Boolean).join('\n\n');
}
