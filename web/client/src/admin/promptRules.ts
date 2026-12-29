export const PROMPT_MAX_LENGTH = 4000;

export function chinesePromptRule(label: string, required = true) {
  return {
    validator: async (_rule: unknown, value?: string) => {
      const text = (value ?? '').trim();
      if (!text) {
        if (required) throw new Error(`请填写${label}`);
        return;
      }
      if (/[A-Za-z]/.test(text)) {
        throw new Error('提示词仅支持中文，不能包含英文字母');
      }
      if (!/[\u3400-\u9fff]/.test(text)) {
        throw new Error('提示词仅支持中文');
      }
      if (text.length > PROMPT_MAX_LENGTH) {
        throw new Error(`${label}最多 ${PROMPT_MAX_LENGTH} 字`);
      }
    },
  };
}
