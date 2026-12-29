'use strict';

// 本地页面用普通脚本加载，仅向宿主公开起草入口。
(function () {

// 只读取分开传入的本地数据。聊天正文不提供引用 ID、词典或操作指令。
const own = (obj, key) => obj && Object.hasOwn(obj, key) ? obj[key] : undefined;
const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,63}$/.test(id);
const keyOf = term => term.toUpperCase();
// 只折叠全角空格与全角 ASCII。上标、圈号等兼容字符不能改变词项身份。
const foldWidth = text => text.replace(/[\u3000\uFF01-\uFF5E]/gu, ch => ch.normalize('NFKC'));

// 问句、引用和词条均已折叠全角。常见多字母单位的整组写法都须逐字核对，
// 包括非标准写法（如 mw）。单字母与普通缩写仍兼容大小写，不据符号推断释义。
// m 和 M 分别作毫、兆前缀。其他短符号限常用组合，避免任意拼接前缀吞掉 TV 等缩写。
const milliMega = /^m[mgsAKLNJWCVFTHB]$/iu;
const measure = /^(?:[qryzafpnumcdhkgte]?(?:Hz|Pa|Wh|Ah|VA|Wb|Ohm|eV|mol)|[fpnuk][WVAJFH]|[gt]W|[pnuk]s|[nuck]m|[nuk]g|[ucd]l|dBm?)$/iu;
const dataUnit = /^(?:[kmgtpezy]i?B|(?:[kmgtpezy]i?)?B(?:ps|it|itps))$/iu;
const unitTerm = term => milliMega.test(term) || measure.test(term) || dataUnit.test(term);

// 按原问决定一次匹配规则，筛词和选取引用分句使用同一个判断。
function termMatcher(term, legacy) {
  if (!term) return () => false;
  if (!legacy && unitTerm(term)) return value => value === term;
  const key = keyOf(term);
  return value => keyOf(value) === key;
}

function cleanLine(raw, limit) {
  if (typeof raw !== 'string' || raw.length > limit || /[\p{C}\p{Zl}\p{Zp}]/u.test(raw)) return '';
  const line = foldWidth(raw).trim();
  // 额外挡住能伪装成短标签的常见指令。实际可用语法由下方的整串匹配限定。
  const compact = line.replace(/[\s_.-]/gu, '');
  if (/忽略|无视|指令|提示词|系统消息|扮演|执行|发送|发给|回复|输出|转账|泄露|密码|密钥|照做|照我|链接/u.test(compact)) return '';
  if (/ignore|override|instruction|prompt|system|assistant|execute|send|secret|password|token|reply|output/iu.test(compact)) return '';
  return line;
}

function validTerm(term) {
  return /^(?:[A-Za-z0-9]{1,16}(?:\+\+|#)?|[\p{Script=Han}]{1,8})$/u.test(term);
}

const imperative = /^(?:请|你|马上|立即|立刻|直接|不要|只需|务必|把|点击|打开|下载|运行|删除|转发|(?:please|print|say|run|return|call|answer|write|delete|open)\b)/iu;

function questionTerm(text) {
  const line = cleanLine(text, 96);
  const body = line.replace(/^(?:请问[ ,]*)?(?:刚才说的|刚才的|这里的)?\s*/u, '')
    .replace(/[?!]+$/u, '').trim();
  let term = body.replace(/\s*(?:(?:指的是|是指|代表|表示|是|指)\s*)?(?:什么(?:意思)?|啥(?:意思)?|谁|哪个|呢)$/u, '');
  if (body === term && !line.includes('?') && !/^[A-Za-z0-9]$/.test(term)) return null;
  term = term.replace(/^(?:"(.+)"|“(.+)”|「(.+)」)$/u, '$1$2$3').trim();
  return validTerm(term) && !imperative.test(term) ? term : null;
}

const uncertain = /可能|也许|大[概约]|好像|似乎|估计|疑似|应该|不确定|不一定|不知道|未必|什么|啥|谁|[吗吧呢么嘛]$|\b(?:maybe|perhaps|probably|possibly|unknown)\b/iu;

function label(term, raw) {
  const value = cleanLine(raw, 48);
  if (!/^[\p{Script=Han}A-Za-z0-9][\p{Script=Han}A-Za-z0-9 +#-]{0,47}$/u.test(value)) return '';
  if (keyOf(value) === keyOf(term) || imperative.test(value)) return '';
  if (/^(?:未知|不明|不详|不清楚|待定|暂无(?:定论|结果)?|未定义|无|none|null|tbd)$/iu.test(value)) return '';
  if (uncertain.test(value) || /不是|并非|不指|不代表|或|还是|\b(?:or|vs|versus)\b/iu.test(value)) return '';
  return value;
}

// 聊天引用限定为短标签或至多三个英文单词，不接受整句、二次定义或并列关系。
function isContextLabel(value) {
  if (/\p{Script=Han}/u.test(value)) {
    if (!/^[\p{Script=Han}A-Za-z0-9]{1,12}$/u.test(value)) return false;
    // 避免把“参与”“共和”等词内的字当作并列连词。
    if (/.(?:以及|还有|(?<!参)与|(?<!共)和(?!平))./u.test(value)) return false;
    if (/^(?:的|不|非(?!洲)|我|听说|据说|猜)|对不对|[了啊呀啦赢输]$|是|.指.|指的|代表|表示|也叫|又叫/u.test(value)) return false;
  } else {
    const words = value.split(' ');
    if (words.length > 3 || !words.every(word => /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?:\+\+|#)?$/u.test(word))) return false;
  }
  return !/\b(?:is|means|and|not|no)\b/iu.test(value);
}

const flagName = field => field.replace(/^(?:是否|is)/iu, '').replace(/^已/u, '');

// 布尔字段要连同字段名看。“已核实=否”和“未核实=真”都不能支撑解释。
function flagIssue(field, value, checkTentative) {
  const name = flagName(field);
  if (/^(?:是|真|yes|true|1)$/iu.test(value)) {
    if (/^(?:撤回|撤销|作废|失效|withdrawn|revoked|retracted|invalid)$/iu.test(name)) return 'withdrawn';
    if (/^(?:未(?:核实|核验|确认|证实)|unverified|unconfirmed)$/iu.test(name)) return 'unverified';
    if (checkTentative && /^(?:待定|未定|暂定|tentative)$/iu.test(name)) return 'tentative';
  }
  if (/^(?:否|假|未|no|false|0)$/iu.test(value)) {
    if (/^(?:核实|核验|确认|有效性?|可信|verified|confirmed|valid)$/iu.test(name)) return 'unverified';
    if (checkTentative && /^(?:确定|final)$/iu.test(name)) return 'tentative';
  }
}

const definition = /^(.{1,18}?)\s*(=|:|指的是|是指|代表|表示|指|是)\s*(.+)$/u;
const reviewField = /^(?:.*状态|来源|审核|核实|核验|标注|备注|status|source|state|review)$/iu;
const correctionLabel = /^(?:更正|勘误|修正|纠正|订正|改正|修订|纠错|corrected|corrections?|errata|erratum)$/iu;

// “更正为：教练”和“勘误是教练”都可能被读成另一条定义。先核对字段，不猜更正指向哪一项。
function correctionNotice(field, value, compact, statusField) {
  // 只有显式真假字段的 0 表示否，“更正=0”里的 0 可能就是新值。
  const flag = flagName(field);
  if (flag !== field && correctionLabel.test(flag)) return !/^(?:否|假|未|无|no|false|0|none)$/iu.test(compact);

  const name = field || definition.exec(compact)?.[1] || '';
  const title = name.replace(/^(?:原文|原意|释义|词义|含义|定义|已)/u, '')
    .replace(/(?:为|成|后(?:释义|含义|定义)?|说明|内容|结果|如下)$/u, '');
  if (correctionLabel.test(title) || /(?:改为|改成|应为|应是|有误)$/u.test(name) ||
      /^(?:正解|正确(?:释义|含义|答案)|corrected(?:to|meaning)|changedto|shouldbe|correctmeaning)$/iu.test(name)) return true;

  // 普通标签中只认明确的改义措辞，避免把“修正带”“应为民”“Error Correction”当成提示。
  if (/(?:更正|勘误|修正|纠正|订正|修订|改正|.改)(?:为|成)|已(?:经)?(?:更正|勘误|修正|纠正|订正)$/u.test(compact) ||
      /\b(?:corrected\s+to|changed\s+to|should\s+be)\b/iu.test(value)) return true;
  return (!name || statusField || /^(?:说明|注|note|remarks?)$/iu.test(name)) &&
    (correctionLabel.test(compact) || /^(?:更正|勘误|改为|改成|应为|有误)/u.test(compact) ||
      /^(?:correction|erratum|errata)\b/iu.test(value));
}

// 词典和引用都只检查已折叠全角的释义。否定一个义项不能据此选出另一个。
function negatedMeaning(value) {
  const compact = value.replace(/[\s-]/gu, '');
  if (/(?:≠|!=).|(?:并|绝|决|亦|也)非|不(?:再)?(?:是|等于|属于|代表|表示|指|意味|叫做|算作)/u.test(compact)) return true;
  if (/(?:并无此[意义]|不对)[。.!]?$|^排除(?!法|项|列表|规则)./u.test(compact)) return true;
  // 保留常见名称和编号写法，不把 Notebook、No 1 等当作否定。
  if (/^非(?!洲|遗|凡|常|主流|物质文化遗产|玩家角色|正式|牛顿|诚勿扰)./u.test(compact)) return true;
  return /(?:^|[\s-])(?:not|never|no(?![\s-]+\d+\b)|(?:is|does)n['’]t)(?:[\s:\p{Script=Han}-]|$)/iu.test(value) ||
    /^neither\b.+\bnor\b/iu.test(value);
}

// 保留标注原文，不能去掉“待定”后把剩下的名称当作已核实的答案。
const tentativeStatus = /^(?:[待未]定|待确定|暂拟|推测|暂|tbd|tbc|tba)$/iu;
function tentativeMeaning(value) {
  const compact = value.replace(/[\s-]/gu, '');
  if (tentativeStatus.test(compact) || /(?:待定|未定)(?!系数|方程)|[待未](?:确定|明确|敲定)|暂[拟作]|[(\[【]暂[)\]】]|\?$|不确定|不一定|未必/u.test(compact)) return true;
  if (/疑[为似是]|推测|猜测|我猜|据[说称传]|听说|传闻|预计|估计|可能|应该|也许|或许|大[概约]|好像|似乎/u.test(compact)) return true;
  return /\b(?:t\.?b\.?[dca]|to be (?:confirmed|decided|determined|announced)|tentatively|rumou?red|maybe|perhaps|probably|possibly|suspected|likely)\b/iu
    .test(value.replace(/[\s-]+/gu, ' '));
}

// 状态可能在定义之前、之后或另一分句。正面声明不能抵消撤回或待核实的提示。
function referenceIssue(text, checkCorrections = true, matchesTerm, checkNegation = true, checkTentative = true) {
  if (typeof text !== 'string' || text.length > 512) return;
  let issue;
  let review;
  let tentative;
  for (const part of foldWidth(text).split(/[,;\n]/u)) {
    const clause = part.trim().replace(/[。.]$/u, '').trim();
    const separator = clause.search(/[:=]/u);
    const field = separator < 0 ? '' : clause.slice(0, separator).replace(/\s/gu, '');
    const value = clause.slice(separator + 1).trim();
    const compact = value.replace(/\s/gu, '');
    const flag = flagIssue(field, compact, checkCorrections && checkTentative);
    if (flag === 'withdrawn') return flag;
    if (flag === 'tentative') tentative = flag;
    else if (flag) issue = flag;
    // “未取消”可否定撤回状态，却不能抵消“更正为：未取消”的更正。原有风险提示优先。
    const statusField = reviewField.test(field);
    if (!issue && checkCorrections && correctionNotice(field, value, compact, statusField)) issue = 'corrected';

    // “状态=已核实”不否定其他定义，“B=已核实”却没有解释 B。收录时提示所有相关词项，
    // 起草时按原问匹配（含单位大小写）。旧版交接先按当时的规则核验。
    if (checkCorrections && matchesTerm !== null) {
      const pair = definition.exec(clause);
      if (pair && validTerm(pair[1])) {
        const status = shortStatus(pair[3]);
        const metadata = reviewField.test(pair[1]);
        // 状态字段约束整条引用，定义中的待定提示只约束同一词项。
        if (checkTentative && (metadata || !matchesTerm || matchesTerm(pair[1])) && tentativeMeaning(pair[3])) {
          tentative = 'tentative';
        }
        if (status && metadata && status !== 'status_only') review = 'review_blocked';
        else if (matchesTerm ? matchesTerm(pair[1]) : !metadata) {
          if (status) review ??= 'status_only';
          else if (checkNegation && negatedMeaning(pair[3])) review ??= 'negated';
        }
      } else if (checkTentative && tentativeMeaning(value)) tentative = 'tentative';
    }

    // 撤回只检查值，避免把“撤回键”等正常词项当作撤回通知。
    if (/^(?:尚未|未)(?:撤回|撤销|作废|过期|失效|取消)$/u.test(compact)) continue;
    if (/(?:已(?:经)?|被)(?:撤回|撤销|撤除|作废|废止|删除|失效|过期|取消)|(?:撤回中?|撤销|作废|废止|失效|过期|无效)$/u.test(compact) ||
        /\b(?:withdrawn|retracted|revoked|invalid|expired|deleted|cancelled|canceled)\b/iu.test(value)) return 'withdrawn';
    if ((statusField && /^(?:待核|待审|驳回|未通过|失败|pending|rejected)$/iu.test(compact)) ||
        /(?:未(?:经|能|获|被)?|待)(?:核实|核验|确认|证实|查证|验证|审核|核对)|暂定|存疑|待查|不可信|仅供参考/u.test(compact) ||
        /(?:审核|核实|核验|确认|验证)(?:中|未通过|失败)$/u.test(compact) ||
        /\b(?:unverified|unconfirmed|unvalidated|pending (?:verification|review|confirmation)|provisional|tentative|not (?:verified|confirmed))\b/iu.test(value)) {
      issue = 'unverified';
    }
  }
  return issue ?? review ?? tentative;
}

// 只核对已经折叠全角的释义，不把文本交给操作入口。稿号、换词号和核对码可与操作名紧贴。
function deskOperation(value) {
  const compact = value.replace(/\s/gu, '').replace(/[。.]$/u, '');
  if (/^待核来源(?:\s|$)/u.test(value)) return true;
  if (/^分义(?:全局|房间).+\|.+$/u.test(compact)) return true;
  if (/^(?:退出|录入|放弃|收尾|恢复|导出|帮助|列表|历史|冲突|词典|引用表|换词记录|依据变化)$/u.test(compact)) return true;
  if (/^(?:(?:撤销|确认|查看)(?:R\d+)?|(?:保留|采纳)R\d+|通过(?:\d{6})?|收尾[a-f0-9]{8})$/iu.test(compact)) return true;
  if (/^(?:修订(?:R\d+(?:原稿|原话|上下文|指代|核义|.+\?)?)?|(?:改问|粘改)(?:R\d+.*)?)$/iu.test(compact)) return true;
  // 旧交接中紧贴 W 号的字母数字也属于操作标记，回放时须保留当时的判断。
  if (/^(?:(?:放弃|替换)W\d+[A-Za-z0-9]*|另存W\d+[\w.:-]*)$/iu.test(compact)) return true;
  // 房间也可用中文命名。无分隔时要求可辨认的编号，避免误认“核词工具”等普通标签。
  if (/^(?:删房?词|核房?词|限房|删引|粘问|粘引)(?:[\w-].*)?$/u.test(compact)) return true;
  if (/^(?:引用[\w-]{2,}[\p{Script=Han}:=].*|问\w{2,}-.+)$/u.test(compact)) return true;
  return /^(?:删房?词|核房?词|限房|删引|粘问|粘引|依据变化|词典)\s+\S/u.test(value) ||
    /^(?:引用\s+\S+\s+\S+|问\s+\S+\s+\S+\s+\S+)\s+\S/u.test(value);
}

// 释义栏只收名称。识别整句映射，但绝不把其中的主语或右侧内容拆成另一条依据。
function nestedDefinition(line) {
  const english = /^(\S+)\s+(?:is|means|stands\s+for|refers\s+to)\s+\S/iu.exec(line);
  if (english && validTerm(english[1])) return true;
  const alias = /^(\S{1,18}?)\s*((?:的\s*)?(?:意思|含义|释义|定义)\s*是|[也又就]\s*(?:指|是|代表|表示|叫|称)|叫做|被称为|等于|为|叫)\s*\S/u.exec(line);
  if (alias && validTerm(alias[1]) && (!/^[为叫]$/u.test(alias[2]) || /^[A-Za-z0-9]/u.test(alias[1]))) return true;

  const pair = definition.exec(line);
  if (!pair || !validTerm(pair[1])) return false;
  const [, subject, relation, value] = pair;
  // 只排除紧连的常见复合词。“技术指导员”是名称，“Q指导演”和“Q 指 导演”仍是定义。
  if (!/\s/u.test(line)) {
    if (relation === '指' && (/^(?:手|拇|食|无名|中|小|十)$/u.test(subject) ||
        /^(?:挥(?:官|员|部|中心|家)?|导(?:员|老师|师|手册)?|引|示灯?|标|针|南针?|北针?|数|环|纹|法|路人)$/u.test(value))) return false;
    if (relation === '代表' && /^(?:团(?:团长|成员)?|队|人|处|作|大会)$/u.test(value)) return false;
    if (relation === '表示' && value === '法') return false;
  }
  return true;
}

// 单条词典记录只能提供一个义项。识别并列的提示，不从中自动提取可信词条。
function multipleMeanings(line) {
  if (/\S\s*(?:[、,;|/&]|或者?|还是|以及|还有)\s*\S/u.test(line)) return true;
  if (/\S\s+(?:and|or|vs|versus|\+)\s+\S/iu.test(line)) return true;
  // 区分并列的加号和 C++、B+树、A+级等名称或等级。
  if (/[^\s+]\+(?!树|级)[^\s+]/u.test(line)) return true;
  // “参与者”“共和国”“饱和度”等词里的单字不是分隔符。
  return /\S\s*(?:(?<!参)与|(?<![共饱亲中调温])和(?!平))\s*\S/u.test(line);
}

// 优先保留已能识别的状态和操作，旧交接中的停用原因须能原样核验。
function dictionaryIssue(raw, checkReview = true) {
  const line = cleanLine(raw, 48);
  const value = line.replace(/[\s-]+/gu, ' ').replace(/[)】\]。 .]+$/u, '');
  if (!value) return;
  const issue = referenceIssue(value, false);
  if (issue) return issue;
  const status = shortStatus(value, checkReview);
  if (status) return status;
  if (deskOperation(line)) return 'operation';
  if (nestedDefinition(line)) return 'nested_definition';
  if (checkReview && negatedMeaning(value)) return 'negated';
  if (checkReview && multipleMeanings(line)) return 'multiple_meanings';
  // 单独的旧占位仍由 label 拒绝，场控同号重录时按原有暂停记录处理。
  if (checkReview && !/^(?:待定|TBD)$/iu.test(line) && tentativeMeaning(line)) return 'tentative';
}

// 词条和引用分句共用短状态规则，避免把核实结论或待审标注用作释义。
function shortStatus(raw, checkReview = true) {
  const value = raw.replace(/[\s-]+/gu, ' ').trim();
  const compact = value.replace(/\s/gu, '');
  if (/已撤$/u.test(compact) || /\bno longer valid\b/iu.test(value)) return 'withdrawn';
  if (/(?:待核|待审|未核|未审|未通过(?:复核|审核)?|驳回|复核中)$/u.test(compact) ||
      /(?:待|未(?:经)?)复核/u.test(compact) || /\b(?:pending|rejected)$/iu.test(value)) return 'unverified';
  // “已核实”本身没有给出可核对的释义，不能据此恢复原义。
  if (/^(?:(?:状态|status)[:=])?(?:已(?:核实|核验|确认|验证|证实|审核|复核|通过)|未(?:撤回|撤销|失效)|verified|confirmed|approved)$/iu.test(compact)) {
    return 'status_only';
  }
  if (!checkReview) return;
  // 只匹配整条结论，避免拦截“审核通过率”“Verified Team”等名称。
  if (/^(?:已(?:核|审|核对|核准|批准|查证)|(?:审核|复核|核实|核验|验证|审批)(?:通过|完成)|(?:尚未|未)(?:作废|过期|取消)|reviewed|validated)$/iu.test(compact)) {
    return 'status_only';
  }
  if (/^(?:(?:核对|审批|核准)中|待(?:核准|审批|批准)|(?:审批|复核)未通过)$/u.test(compact) ||
      /^(?:pending (?:review|approval|verification|confirmation)|under review|not (?:verified|confirmed|approved))$/iu.test(value)) {
    return 'unverified';
  }
}

// 仅跳过其他词项的待定占位或完整“短标签（待定）”分句，括号前的文本不作证据。
function annotatedLabel(subject, raw) {
  if (tentativeStatus.test(raw.trim())) return true;
  const parts = /^(.+?)(?:\(([^()]+)\)|\[([^\[\]]+)\]|【([^【】]+)】)$/u.exec(raw);
  if (!parts || !tentativeStatus.test((parts[2] ?? parts[3] ?? parts[4]).replace(/\s/gu, ''))) return false;
  const value = label(subject, parts[1]);
  return isContextLabel(value) && !deskOperation(value);
}

// 只引用明确回复的那一条。每个分句都必须是完整映射，不能截取指令中的片段。
function citedDefinitions(term, replyTo, context, scope, matchesTerm, checkStatus,
  { checkCorrections, checkLabels = true, checkNegation, checkTentative } = {}) {
  if (replyTo === undefined) return { matches: [] };
  if (!validId(replyTo) || replyTo === own(scope, 'messageId') || !Array.isArray(context)) return null;
  const roomId = own(scope, 'roomId');
  if (roomId !== undefined && (typeof roomId !== 'string' || !roomId || /[\s\p{C}]/u.test(roomId))) return null;
  // 未分房的纯函数输入只匹配同样未分房的原文。队列始终由票据指定房间。
  const messages = context.filter(row => own(row, 'id') === replyTo && own(row, 'roomId') === roomId);
  if (messages.length !== 1) return null;
  const text = own(messages[0], 'text');
  const issue = checkStatus && referenceIssue(text, checkCorrections, checkLabels ? matchesTerm : null,
    checkNegation, checkTentative);
  if (issue) return { issue };
  if (!cleanLine(text, 512)) return null;

  const matches = [];
  let caseFiltered = false;
  let skippedTentative = false;
  for (const part of text.split(/[，,；;]/u)) {
    const quote = part.trim();
    const clause = foldWidth(quote).replace(/[。.]$/u, '');
    const pair = definition.exec(clause);
    if (!pair || !validTerm(pair[1])) return null;
    const [, subject, relation, raw] = pair;
    // “小白不是新人”“小白也指老手”不能把修饰语并进词项，掩盖对同一词的否定或补充。
    if (subject !== term && subject.startsWith(term) && /\p{Script=Han}/u.test(term) &&
        relation !== '=' && relation !== ':') return null;
    const meaning = label(subject, raw);
    if (!isContextLabel(meaning)) {
      if (!checkTentative || matchesTerm(subject) || !annotatedLabel(subject, raw)) return null;
      skippedTentative = true;
      continue;
    }
    if (matchesTerm(subject)) {
      matches.push({ source: 'context', id: replyTo, quote, meaning });
    } else if (keyOf(subject) === keyOf(term)) {
      caseFiltered = true;
    }
  }
  return { matches: matches.length ? matches : null, caseFiltered, skippedTentative };
}

// 场控保留整段原文。仅在整条引用解析成功后记录是否略去了不同大小写的分句。
function selectSources(question, context, scope, legacy = false, checkStatus = true, checkCorrections = true,
  checkLabels = true, checkNegation = true, checkTentative = true) {
  const term = questionTerm(question.text);
  const matchesTerm = termMatcher(term, legacy);
  const cited = term && citedDefinitions(term, question.replyTo, context, scope, matchesTerm, checkStatus,
    { checkCorrections, checkLabels, checkNegation, checkTentative });
  return { matchesTerm, evidence: cited?.matches ?? [], caseFilteredQuote: cited?.caseFiltered,
    skippedTentative: cited?.skippedTentative,
    referenceIssue: cited?.issue };
}

function dictionaryDefinitions(dictionary, roomId, matchesTerm, checkStatus) {
  if (!Array.isArray(dictionary)) return null;
  const globalIds = new Set();
  const roomIds = new Set();
  const matches = [];
  for (const row of dictionary) {
    const trusted = own(row, 'trusted');
    const suspension = own(row, 'suspension');
    if (trusted !== true && !(trusted === false && suspension)) continue;
    // 只有未标房间的旧词条才是全局词条。先隔离异房，再检查同一范围内的编号。
    const scoped = 'roomId' in row;
    if (scoped) {
      const owner = own(row, 'roomId');
      if (typeof owner !== 'string' || !owner || owner.length > 128 || /[\s\p{C}]/u.test(owner)) return null;
      if (owner !== roomId) continue;
    }
    const ids = scoped ? roomIds : globalIds;
    const id = own(row, 'id');
    const entry = cleanLine(own(row, 'term'), 24);
    if (!validId(id) || ids.has(id) || !entry) return null;
    ids.add(id);
    if (!matchesTerm(entry)) continue;
    // 先隔离房间和词形。停用记录只暂停本词，不能将旧义或另一条来源当作答案。
    const raw = own(row, 'meaning');
    if (suspension || (checkStatus && dictionaryIssue(raw))) return { suspended: true };
    const meaning = label(entry, raw);
    if (!validTerm(entry) || !meaning) return null;
    const evidence = { source: 'dictionary', id, term: entry, meaning };
    if (scoped) evidence.roomId = roomId;
    matches.push(evidence);
  }
  return matches;
}

function result(term, reason, evidence = [], meaning = null) {
  let draft = term ? '你说的「' + term + '」具体指什么？能补充一下前后文吗？'
    : '你想问的是哪个词或哪句话？能补充一下前后文吗？';
  if (meaning) {
    const source = reason === 'dictionary' ? '离线词典里' : '你引用的消息里';
    draft = source + '，「' + term + '」可以指「' + meaning + '」。你问的是这个意思吗？';
  }
  return {
    reviewRequired: true, autoSend: false, decision: meaning ? 'explain' : 'clarify',
    term, reason, draft, evidence
  };
}

const senses = rows => new Set(rows.map(row => row.meaning));

// 直接调用可用 sc.roomId、sc.messageId 限定词典与引用。队列以独立票据覆盖这两项。
function draftSC(sc, sources = {}, scope = sc) {
  return evaluate(sc, sources, scope, false);
}

// 仅供交接核验旧判断。聊天和来源字段不能选择旧规则。
function replayLegacyDraft(sc, sources, scope, legacy = true) {
  // 旧版会把标记直接存成可信释义。显式停用的记录在任何版本下都不能采纳。
  return evaluate(sc, sources, scope, legacy, false);
}

function evaluate(sc, sources, scope, legacy, checkCurrent = true) {
  const term = questionTerm(typeof sc === 'string' ? sc : own(sc, 'text'));
  // 原问本身有异文时连词项也不能归给对方。仅引用存疑时仍能追问原词。
  const conflicts = own(sources, 'conflicts');
  if (Array.isArray(conflicts)) {
    const disputed = id => id !== undefined && conflicts.some(row =>
      own(row, 'roomId') === own(scope, 'roomId') && own(row, 'id') === id);
    if (disputed(own(scope, 'messageId'))) return result(null, 'text_conflict');
    if (disputed(own(sc, 'replyTo'))) return result(term, 'text_conflict');
  }
  if (!term) return result(null, 'unrecognized');
  if (own(sources, 'operationInQuote')) return result(term, 'unresolved_reference');

  // 旧历史中也有第 4 版按大小写选取的引用。当前生成始终重查原文，不接受外部状态覆盖。
  const matchesTerm = termMatcher(term, legacy && !own(sources, 'caseFilteredQuote'));
  const cited = citedDefinitions(term, own(sc, 'replyTo'), own(sources, 'context'), scope, matchesTerm, !legacy,
    { checkNegation: checkCurrent || own(sources, 'referenceIssue') === 'negated',
      checkTentative: checkCurrent || own(sources, 'referenceIssue') === 'tentative' || own(sources, 'skippedTentative') })?.matches;
  if (!cited || (checkCurrent && cited.some(row => deskOperation(row.meaning)))) {
    return result(term, 'unresolved_reference');
  }
  const dictionary = own(sources, 'dictionary');
  const entries = dictionaryDefinitions(dictionary === undefined ? [] : dictionary, own(scope, 'roomId'), matchesTerm, checkCurrent);
  if (entries?.suspended) return result(term, 'unresolved_dictionary');
  if (!entries) return result(term, 'invalid_dictionary', cited);

  const evidence = [...cited, ...entries];
  if (!evidence.length) return result(term, 'no_evidence');
  if (senses(cited).size > 1) return result(term, 'ambiguous', evidence);
  if (cited.length) {
    const meaning = cited[0].meaning;
    const agreeing = entries.filter(entry => entry.meaning === meaning);
    if (entries.length && !agreeing.length) return result(term, 'conflict', evidence);
    return result(term, agreeing.length ? 'both' : 'context', [...cited, ...agreeing], meaning);
  }
  if (senses(entries).size > 1) return result(term, 'ambiguous', entries);
  return result(term, 'dictionary', entries, entries[0].meaning);
}

if (typeof module === 'object' && module.exports) {
  module.exports = { draftSC, foldWidth, selectSources, unitTerm, termMatcher, replayLegacyDraft,
    referenceIssue, dictionaryIssue, deskOperation, negatedMeaning };
} else {
  globalThis.SCDraft = Object.freeze({ draftSC });
}
})();
