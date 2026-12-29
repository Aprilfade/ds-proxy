'use strict';

(function () {
  const commonJS = typeof module === 'object' && module.exports;
  const engine = commonJS ? require('../sc-draft.js') : globalThis.SCDraft;
  if (typeof engine?.draftSC !== 'function') throw new Error('请先加载 sc-draft.js');
  const { draftSC } = engine;
  const limit = 40;
  const validId = id => typeof id === 'string' && /^[^\s\p{C}]{1,128}$/u.test(id);
  const string = value => typeof value === 'string' ? value : '';

  // 引用身份与信任来自宿主。只复制本条 SC 所指向的同房原文。
  function question({ ask, roomId, messageId, replyTo, reference }) {
    const sc = { text: string(ask), roomId, messageId };
    const context = [];
    if (replyTo !== undefined || reference != null) {
      // 指定过引用却不能核实时也保留引用请求，禁止回退到单独核词。
      sc.replyTo = string(replyTo);
      if (validId(roomId) && validId(messageId) && reference &&
          Object.hasOwn(reference, 'trusted') && reference.trusted === true &&
          reference.roomId === roomId && reference.id === sc.replyTo) {
        context.push({ roomId, id: sc.replyTo, text: string(reference.text) });
      }
    }
    return { sc, context };
  }

  function review({ sc, context }, term, meaning) {
    term = string(term).trim();
    meaning = string(meaning).trim();
    // 核词栏只填了一半时，请场控补齐或明确清空两栏。
    if (Boolean(term) !== Boolean(meaning)) {
      return measure({ ...draftSC(sc.text), reason: 'incomplete' });
    }
    const dictionary = term ? [{ id: 'manual', term, meaning, trusted: true }] : [];
    const result = draftSC(sc, { context, dictionary });
    // 人工核词只对本次有效，回复不声称查过持久词库。
    if (result.reason === 'dictionary') result.draft = result.draft.replace(/^离线词典里/u, '按本次核词');
    return measure(result);
  }

  function measure(result) {
    const utf16Length = result.draft.length;
    return { ...result, utf16Length, needsShortening: utf16Length > limit };
  }

  function suggest(input) {
    return review(question(input ?? {}), input?.term, input?.meaning);
  }

  const reasons = {
    incomplete: '请补齐本次核词，或清空两栏。',
    unrecognized: '问句不明确，请核对原话。',
    no_evidence: '没有匹配的已核实依据。',
    unresolved_reference: '无法核实本条同房引用。',
    unresolved_dictionary: '本次核词含待核实内容。',
    invalid_dictionary: '请核对词项和释义。',
    ambiguous: '存在多个含义。',
    conflict: '引用与本次核词不一致。'
  };

  function render(result) {
    const explain = result.decision === 'explain';
    const lines = [explain ? '【释义草稿】' : '【澄清草稿】', result.draft];
    if (!explain) lines.push(reasons[result.reason] || '请先澄清。');
    for (const row of result.evidence) {
      const source = row.source === 'context' ? '同房引用 ' + row.id + ' ' + row.quote
        : '本次人工核词 ' + row.term + ' = ' + row.meaning;
      lines.push((explain ? '依据 · ' : '待核对 · ') + source);
    }
    lines.push('草稿 ' + result.utf16Length + ' / ' + limit + ' 个 UTF-16 单元' +
      (result.needsShortening ? '，超过上限，请人工缩短。' : '。'));
    lines.push('须人工确认，未发送。');
    return lines.join('\n');
  }

  const mounted = new WeakMap();

  function mount(root = globalThis.document, { roomId } = {}) {
    function find(id) {
      const node = root?.getElementById?.(id) ?? root?.querySelector?.('#' + id);
      if (!node) throw new Error('审核面板缺少 #' + id);
      return node;
    }
    const ask = find('scAsk');
    const term = find('scTerm');
    const meaning = find('scMeaning');
    const button = find('scSuggest');
    const output = find('scResult');
    mounted.get(button)?.destroy();

    let current = question({ ask: ask.value, roomId });
    let active = true;
    function clear() {
      output.textContent = '';
    }
    function reset(next) {
      current = next;
      ask.value = current.sc.text;
      term.value = meaning.value = '';
      clear();
    }
    function edit() {
      if (ask.value !== current.sc.text) {
        // 空面板可由宿主一次填入三栏。换问时丢弃旧依据，不回写正在输入的问句。
        if (current.sc.text || current.sc.replyTo !== undefined) term.value = meaning.value = '';
        current = question({ ask: ask.value, roomId });
      }
      clear();
    }
    function generate(event) {
      event?.preventDefault();
      if (!active) return;
      edit();
      const result = review(current, term.value, meaning.value);
      output.textContent = render(result);
      return result;
    }
    function listen(method) {
      for (const field of [ask, term, meaning]) {
        field[method]('input', edit);
        field[method]('change', edit);
      }
      button[method]('click', generate);
    }

    const panel = {
      suggest: generate,
      setQuestion(input) {
        // 切房后迟到的旧房消息不得覆盖当前问题。
        if (!active || !input || input.roomId !== roomId) return false;
        reset(question(input));
        return true;
      },
      setRoom(nextRoom) {
        if (!active) return;
        roomId = nextRoom;
        reset(question({ roomId }));
      },
      destroy() {
        if (!active) return;
        active = false;
        listen('removeEventListener');
        mounted.delete(button);
        reset(question({}));
      }
    };
    clear();
    listen('addEventListener');
    mounted.set(button, panel);
    return panel;
  }

  const api = Object.freeze({ mount, suggest });
  if (commonJS) module.exports = api;
  else globalThis.SCPanel = api;
})();
