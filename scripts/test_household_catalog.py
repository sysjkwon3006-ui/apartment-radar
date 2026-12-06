import unittest

from build_household_catalog import extract_catalog, household_key, household_lookup


def apartment(complex_id, parcel_id, address, count, name, building_name="", kind="1"):
    return {
        "단지고유번호": complex_id, "필지고유번호": parcel_id, "주소": address,
        "세대수": count, "단지종류": kind,
        "단지명_공시가격": name, "단지명_건축물대장": building_name, "단지명_도로명주소": "",
    }


class TestHouseholdCatalog(unittest.TestCase):
    def build_lookup(self, *rows):
        return household_lookup(extract_catalog(rows, {"11170", "41597"}, "2026-08-31"))

    def test_explicit_aliases_require_the_same_full_parcel(self):
        lookup = self.build_lookup(apartment(
            "11170100000001", "1117010100100010000", "서울특별시 용산구 후암동 1-10",
            "567", "단지ＳＫ아파트", "단지 주공",
        ))
        key = household_key("11170", "후암동", "0001-0010", "단지 SK")
        self.assertEqual(lookup[key], 567)
        self.assertEqual(lookup[household_key("11170", "후암동", "1-10", "단지주공")], 567)
        self.assertNotIn(household_key("11170", "후암동", "1", "단지SK"), lookup)
        self.assertNotIn(household_key("11170", "후암동", "산1-10", "단지SK"), lookup)
        self.assertNotIn(household_key("11170", "후암동", "1-10", "단지SK2차"), lookup)

    def test_shared_name_is_ambiguous_even_when_counts_agree(self):
        first = apartment(
            "11170100000001", "1117010100100010000", "서울특별시 용산구 후암동 1",
            "567", "공통별칭", "1단지",
        )
        second = apartment(
            "11170100000002", "1117010100100010000", "서울특별시 용산구 후암동 1",
            "567", "공통별칭 아파트", "2단지",
        )
        lookup = self.build_lookup(first, first, second)
        self.assertNotIn(household_key("11170", "후암동", "1", "공통별칭"), lookup)
        self.assertEqual(len(lookup), 2)

    def test_apartments_need_positive_counts_and_consistent_addresses(self):
        lookup = self.build_lookup(
            apartment(
                "11170100000001", "1117010100100010000", "서울특별시 용산구 후암동 2",
                "567", "지번불일치",
            ),
            apartment(
                "11170100000001", "1117010100100010002", "서울특별시 용산구 후암동 1-3",
                "567", "부번불일치",
            ),
            apartment(
                "11170100000001", "1117010100100010000", "서울특별시 용산구 후암동 1",
                "", "빈세대수",
            ),
            apartment(
                "11170100000001", "1117010100100010000", "서울특별시 용산구 후암동 1",
                "567", "연립", kind="2",
            ),
        )
        self.assertEqual(lookup, {})

    def test_old_hwaseong_code_remaps_only_dongtan(self):
        lookup = self.build_lookup(
            apartment(
                "41590100000001", "4159010900100010000", "경기도 화성시 오산동 1",
                "503", "동탄단지",
            ),
            apartment(
                "41590100000002", "4159010900100010000", "경기도 화성시 병점동 1",
                "503", "병점단지",
            ),
        )
        self.assertEqual(lookup[household_key("41597", "여울동", "1", "동탄단지")], 503)
        self.assertEqual(lookup[household_key("41597", "오산동", "1", "동탄단지")], 503)
        self.assertNotIn(household_key("41597", "병점동", "1", "병점단지"), lookup)


if __name__ == "__main__":
    unittest.main()
