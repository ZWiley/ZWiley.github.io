export function readingTime(markdown: string) {
  const text = markdown
    .replace(/^```[^\n]*$/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/https?:\/\/\S+/g, '');
  const chineseCharacters = (text.match(/\p{Script=Han}/gu) ?? []).length;
  const englishWords = (
    text.match(/[\p{Script=Latin}\p{N}]+(?:['’_-][\p{Script=Latin}\p{N}]+)*/gu) ?? []
  ).length;

  return {
    words: chineseCharacters + englishWords,
    minutes: Math.max(1, Math.ceil(chineseCharacters / 350 + englishWords / 200)),
  };
}

