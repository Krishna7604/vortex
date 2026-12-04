import { ReasoningFilter } from '../services/reasoning-filter.js';

const run = (chunks: string[]) => {
  const f = new ReasoningFilter();
  return chunks.map((c) => f.push(c)).join('') + f.flush();
};

describe('ReasoningFilter', () => {
  it('passes plain text through, dropping leading whitespace', () => {
    expect(run(['  \n', 'Hello', ' world'])).toBe('Hello world');
  });

  it('hides reasoning blocks, even with tags split across chunks', () => {
    expect(run(['<thin', 'king>secret ', 'plan</thi', 'nking>\n\nAnswer: 42'])).toBe('Answer: 42');
    expect(run(['Intro <Reasoning>x', '</REASONING> outro'])).toBe('Intro  outro');
  });

  it('holds back a possible tag start, releases it when it is not a tag', () => {
    const f = new ReasoningFilter();
    expect(f.push('a <th')).toBe('a ');
    expect(f.push('ey said')).toBe('<they said');
    expect(f.push(' 3 < 5')).toBe(' 3 < 5');
  });

  it('never leaks an unterminated reasoning block', () => {
    expect(run(['ok <thinking>never closed'])).toBe('ok ');
  });
});
