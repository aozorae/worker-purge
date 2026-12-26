// 思考模式判定：dispatch（overlay 落点）与 adapters（prefix 资格）共用同一套规则。
// - reasoner / thinking 命名：始终按思考模型处理，显式 disabled 也不能重新开启 prefix。
// - DeepSeek v4 系（deepseek-v4* / deepseek-flash）默认思考，只有 thinking:{type:"disabled"} 才算非思考
//   （enable_thinking 不是官方开关，不参与判定）。
// - deepseek-chat 是已知的默认非思考别名；其它名字（含自定义模型）不算思考模型。
export function isThinkingRequest(model: string, body: any): boolean {
  const name = String(model ?? "").toLowerCase();
  if (/reasoner|thinking/.test(name)) return true;
  if (body?.thinking?.type === "enabled" || body?.enable_thinking === true) return true;
  if (body?.thinking?.type === "disabled") return false;
  return name !== "deepseek-chat" && /^deepseek-(v4|flash)/.test(name);
}

/** 只有已知的 DeepSeek 模型名才谈得上 prefix 资格；自定义/其它厂商模型一律不走 DeepSeek beta。 */
export function isDeepSeekPrefixModel(model: string): boolean {
  const name = String(model ?? "").toLowerCase();
  return name === "deepseek-chat" || /^deepseek-(v4|flash)/.test(name);
}
