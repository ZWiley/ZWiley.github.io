export function formatDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function formatMonthDay(date: Date, separator = '·') {
  return formatDate(date).slice(5).replace('-', separator);
}

export function formatCount(count: number) {
  return count.toLocaleString('zh-CN');
}

