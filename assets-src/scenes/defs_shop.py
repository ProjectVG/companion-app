"""가게 물건 목록(finish.py용). build_shop.py의 OBJECTS와 같아야 한다."""
NAME = '느린 서가'
OBJECTS = [
    ('shelf_poetry', '시집 책장', '창가 쪽 시집 칸. {name:이/가} 좋아하는 시인 책이 있다', ['look']),
    ('counter_ledger', '장부', '카운터 위의 장부와 낡은 금전 등록기', ['look']),
    ('counter_kettle', '커피 주전자', '카운터에서 커피를 내리는 주전자와 머그', ['look']),
    ('window_table', '창가 자리', '창가의 둥근 탁자. 차 도구가 놓여 있다', ['look']),
    ('sign', '가게 간판', '창에 붙인 간판. 밤에는 불이 꺼진다', ['look']),
]
