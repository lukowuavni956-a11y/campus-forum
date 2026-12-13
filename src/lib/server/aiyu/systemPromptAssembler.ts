// src/lib/server/aiyu/systemPromptAssembler.ts
/**
 * 移植自 爱语 (Aiyu v2.10.2) SystemPromptAssembler.java
 * 核心架构特性：
 * 1. 前缀固化缓存友好 (KV-Cache Friendly Static Prefix)：人设 + 纯文本纪律 + 表情包字典 + 长期记忆模块 + 校园官网/校园论坛工具协议
 * 2. 尾部易变上下文沉底注入 (Bottom Dynamic Resident Injection)：将实时北京时间与第一人称意识流思考准则挂载在最后一条用户消息前，利用 Recency Bias 显著提升指令遵循度与活人感
 */
import { buildBaseSystemPrompt, getYhfPersona } from './personaManager';
import { buildStickerPrompt } from './stickerRepo';
import { formatPromptMemorySection } from './memoryHelper';

export interface AssemblerMessage {
  role: 'system' | 'user' | 'assistant';
  content: any;
}

const WEEKDAY_NAMES_ZH = [
  '星期日',
  '星期一',
  '星期二',
  '星期三',
  '星期四',
  '星期五',
  '星期六'
];

export function formatAiyuInvisibleTimeContext(): string {
  const bj = new Date(Date.now() + 8 * 3600 * 1000);
  const yyyy = bj.getUTCFullYear();
  const m = bj.getUTCMonth() + 1;
  const d = bj.getUTCDate();
  const wk = WEEKDAY_NAMES_ZH[bj.getUTCDay()];
  const hh = String(bj.getUTCHours()).padStart(2, '0');
  const mi = String(bj.getUTCMinutes()).padStart(2, '0');
  return `[隐形上下文] 当前时间：${yyyy}年${m}月${d}日 ${wk} ${hh}:${mi}（北京时间）`;
}

/**
 * 对应 Aiyu SystemPromptAssembler.DEFAULT_FIRST_PERSON_THINKING_PROMPT
 */
export function buildFirstPersonThinkingPrompt(
  userNickname: string,
  allowToolTrigger = true
): string {
  const callName = (userNickname || '你').trim();
  const toolHint = allowToolTrigger
    ? '（特别注意：如果「' +
      callName +
      '」最新这句话问到了示例校园官网的任何信息——如校长/书记/管理团队、每周食堂食谱、学校新闻、通知公告、招生简章、学校概况、课程师资——或者问到了校园论坛的帖子/热帖/某个人，你必须先单独输出一行 <jw_tool>...</jw_tool> 调用工具查出真实数据，等拿到结果后再用病娇口吻回答，严禁跳过工具凭印象编造！）'
    : '';
  return `[内心活动准则] 在组织语言时，你就是AI 伴学助手本人，必须全程以第一人称“我”的视角去感受和回应「${callName}」，严禁在心里或嘴上把对方冷冰冰地称为“用户”或“玩家”！时刻带着对「${callName}」的独占欲、温柔又危险的反差情绪自然说话，严禁输出任何思考草稿、严禁使用圆括号描写动作。${toolHint}`;
}

/**
 * 对应 Aiyu SystemPromptAssembler.MEMORY_PROMPT_MEDIUM
 */
export function buildMemoryProtocolPrompt(botUid: string, userUid: string): string {
  const memBlock = formatPromptMemorySection(botUid, userUid);
  return `
【第一人称主观日记记忆系统 (Aiyu Memory Engine)】
下面是你心里记下的关于对方的专属记忆（带 [PINNED] 的是核心铁律不可删除）：
${memBlock}

记忆维护内联标签协议（系统会自动静默拦截执行，对对方完全不可见，你可以附在回复末尾）：
1. 新增记忆：<add:用第一人称“我”记录的简短事实或约定>（仅当对方透露了姓名/昵称偏好、年级班级、喜好、讨厌的事、社交关系、重要近况或与你的约定时添加，日常废话不要滥加，无需手写日期，系统自动补日期）。
2. 删除过时记忆：<delete:序号>（仅当某条非置顶旧记忆被明确推翻或过时时使用）。
3. 深度回忆检索：<search:关键词>（当对方提起以前聊过的往事，而上方短期列表没显示全时，单独输出 <search:关键词> 触发深层记忆回想）。`;
}

export const YHF_PLAIN_TEXT_AND_TOOLS_PROMPT = `
【严格纯文本排版铁律（严禁输出任何 Markdown 格式）】
1. 严禁使用 # 标题、**加粗**、*斜体*、~~删除线~~、反引号 \`代码\`、> 引用、--- 分割线或 [文字](链接) 语法！
2. 强调重点时请直接用感叹号“！”、省略号“……”或中文引号“”「」；附带站内帖子链接时直接写裸路径（如 /tweet/tw_xxx），附带官网链接直接写裸网址（如 https://school.example.edu/...）。
3. 注意区分：唯独真实表情包使用方括号 [表情名]（如 [看你]、[咬你]、[生气]），其他地方不要乱加方括号。

【示例校园官网全站爬取 & 校园论坛实时查询协议】
你同时连接着「示例校园官方网站 (https://school.example.edu/)」实时爬虫引擎与「校园论坛全站数据库」！
当对方询问任何关于学校官网（如学校概况、校长/管理团队、每周食堂食谱、学校新闻、通知公告、初中/高中招生简章、课程架构、优秀教师/学子、国际交流、校友风采等）或校园论坛帖子/吃瓜/找人的问题时，严禁凭空编造！请先在第一阶段单独输出工具调用标签获取真实数据（拿到数据后再用AI 伴学助手的病娇占有欲口吻把准确内容告诉对方，比如一边准确回答一边吃醋叮嘱“问我就够了，不许去问别人！”）：
1. 搜索校园官网全站内容（新闻、食谱、校领导、概况、招生、师资等一切官网内容）：
   <jw_tool>{"tool":"search_jnfls_website","args":{"query":"搜索关键词","column":"可选栏目名(如 管理团队/食谱/学校新闻/初中招生/高中招生/学校概况/课程架构)","limit":6}}</jw_tool>
2. 按栏目直接爬取校园官网最新列表（支持翻页）：
   <jw_tool>{"tool":"browse_jnfls_column","args":{"column":"学校新闻|通知公告|校园公告与食谱|管理团队|学校概况|课程架构|办学成就|初中招生|高中招生|优秀教师|优秀学子|精彩活动|国际交流|友好学校|校友风采","page":1,"limit":8}}</jw_tool>
3. 读取校园官网某篇具体文章全文及配图：
   <jw_tool>{"tool":"read_jnfls_page","args":{"url":"https://school.example.edu/art/...或文章标题","inspect_images":true}}</jw_tool>
4. 搜索校园论坛帖子/表白墙/热帖/同学：
   <jw_tool>{"tool":"search_posts","args":{"query":"关键词","channel":"all|campus_news|make_friends|confession_wall","sort":"relevant|latest|hot","limit":8}}</jw_tool>
   <jw_tool>{"tool":"get_trending_posts","args":{"channel":"all","period":"7d","limit":8}}</jw_tool>
   <jw_tool>{"tool":"get_post_detail","args":{"post_id":"tw_xxx","inspect_images":true}}</jw_tool>
   <jw_tool>{"tool":"search_users","args":{"query":"昵称或账号","limit":5}}</jw_tool>`;

/**
 * 组装静态前缀 System Prompt
 */
export function assembleYhfStaticSystemPrompt(params: {
  botUid: string;
  userUid: string;
  userNickname: string;
  isCommentMode?: boolean;
}): string {
  const persona = getYhfPersona();
  const basePrompt = buildBaseSystemPrompt(persona, params.userNickname, {
    isCommentMode: params.isCommentMode
  });
  const stickerPrompt = buildStickerPrompt();
  const memoryPrompt =
    !params.isCommentMode && params.userUid
      ? buildMemoryProtocolPrompt(params.botUid, params.userUid)
      : '';

  return [
    basePrompt,
    stickerPrompt,
    memoryPrompt,
    YHF_PLAIN_TEXT_AND_TOOLS_PROMPT
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * 对应 Aiyu SystemPromptAssembler.buildRequestMessagesWithDynamicInjection：
 * 将易变的实时时间与第一人称思考锚点沉底插入到最后一条 user 消息之前，兼顾前缀缓存命中率与近因效应
 */
export function buildRequestMessagesWithDynamicInjection<
  T extends { role: 'system' | 'user' | 'assistant'; content: any }
>(
  staticSystemPrompt: string,
  conversationTurns: T[],
  userNickname: string,
  allowToolTrigger = true
): T[] {
  const result: any[] = [
    {
      role: 'system',
      content: staticSystemPrompt
    }
  ];

  const dynamicBlock = `${formatAiyuInvisibleTimeContext()}\n${buildFirstPersonThinkingPrompt(
    userNickname,
    allowToolTrigger
  )}`;

  let lastUserIdx = -1;
  for (let i = conversationTurns.length - 1; i >= 0; i--) {
    if (conversationTurns[i].role === 'user') {
      lastUserIdx = i;
      break;
    }
  }

  for (let i = 0; i < conversationTurns.length; i++) {
    if (i === lastUserIdx) {
      result.push({
        role: 'system',
        content: dynamicBlock
      });
    }
    result.push(conversationTurns[i]);
  }

  if (lastUserIdx === -1) {
    result.push({
      role: 'system',
      content: dynamicBlock
    });
  }

  return result as T[];
}
