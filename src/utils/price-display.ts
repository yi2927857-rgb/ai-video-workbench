import { createContext, useContext } from 'react';

export const MemberPriceContext = createContext(false);
export const useMemberPrice = () => useContext(MemberPriceContext);
export const credits = (yuan: number) => Number((yuan * 10).toFixed(3)).toString();

export function memberPriceText(text: string, member: boolean): string {
  if (!member) return text;
  return text.replace(/(?:¥|￥)\s*(-?[\d.]+)(?=\/秒|\/生成秒)?/g, (_, amount: string, offset: number, whole: string) => {
    const value = Number(amount) * 10;
    if (!Number.isFinite(value)) return '费用待确认';
    const unitRate = /^\/(?:秒|生成秒)/.test(whole.slice(offset + _.length));
    const rounded = Math.round(value);
    return unitRate && rounded > 0 && value !== rounded ? `≈${rounded} 积分` : `${credits(Number(amount))} 积分`;
  });
}
