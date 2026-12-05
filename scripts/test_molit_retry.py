"""Regression coverage for the Nov 27 HTTP-200 gateway outage."""
from io import BytesIO
import unittest
from unittest.mock import patch
import collect_molit as m
from test_molit import SALE_XML


class GatewayRetryTests(unittest.TestCase):
    def fetch(self, responses):
        counter = [0]
        with patch.object(m, "urlopen", side_effect=[BytesIO(x) for x in responses]) as request, patch.object(m.time, "sleep"):
            result = m.fetch_all("sale", "41135", "202612", "fixture-key", counter)
        return result, counter[0], request.call_count

    def test_missing_body_recovers_without_losing_page(self):
        result, calls, requests = self.fetch([b"<response><header><resultCode>00</resultCode></header></response>", SALE_XML])
        self.assertEqual(len(result), 1)
        self.assertEqual((calls, requests), (2, 2))

    def test_malformed_xml_recovers(self):
        result, calls, _ = self.fetch([b"<broken", SALE_XML])
        self.assertEqual((len(result), calls), (1, 2))

    def test_persistent_missing_body_fails_closed(self):
        with self.assertRaises(m.APIError):
            self.fetch([b"<response/>" for _ in range(m.RETRY_COUNT)])

    def test_access_denied_is_not_retried_or_echoed(self):
        response = b"<response><header><resultCode>20</resultCode><resultMsg>secret-in-gateway-message</resultMsg></header></response>"
        with patch.object(m, "urlopen", return_value=BytesIO(response)) as request, patch.object(m.time, "sleep"):
            with self.assertRaises(m.APIError) as error:
                m.fetch_all("sale", "41135", "202612", "fixture-key", [0])
        self.assertEqual(request.call_count, 1)
        self.assertNotIn("secret-in-gateway-message", str(error.exception))

    def test_valid_zero_count_is_not_an_outage(self):
        result, calls, _ = self.fetch([b"<response><body><totalCount>0</totalCount></body></response>"])
        self.assertEqual((result, calls), ([], 1))

    def test_retry_calls_respect_safety_limit(self):
        with patch.object(m, "urlopen", return_value=BytesIO(b"<response/>")) as request, patch.object(m.time, "sleep"):
            with self.assertRaisesRegex(m.APIError, "safety limit"):
                m.fetch_all("sale", "41135", "202612", "fixture-key", [m.MAX_CALLS-1])
        self.assertEqual(request.call_count, 1)
