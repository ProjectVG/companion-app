/** 장면 렌더 사진이 오기 전의 자리 표시 사진(설명이 "자리 표시:"로 시작). 그림 대신 옅은 빈 칸과 아이콘을 보인다. */
export const isPlaceholder = (desc: string): boolean => desc.startsWith('자리 표시')
