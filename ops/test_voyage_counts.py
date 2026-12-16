"""python3 -B -m unittest test_voyage_counts -v (from ops/)"""
import unittest

import voyage_counts


MAX = 2**53 - 1
PIN = {'boot': 'boot-id', 'pid': '4242', 'start': '998877'}
NOW = 1000.0


def record(**changes):
    value = {
        'boot': PIN['boot'],
        'pid': PIN['pid'],
        'start': PIN['start'],
        'at': NOW,
        'counts': {'requests': 3, 'queue': 1},
    }
    value.update(changes)
    return value


def pin(**changes):
    value = dict(PIN)
    value.update(changes)
    return value


class ParseMetricsTests(unittest.TestCase):
    def test_parses_both_exact_fields(self):
        text = 'llamacpp:requests_processing 3\nllamacpp:requests_deferred 0\n'
        self.assertEqual(voyage_counts.parse_metrics(text),
                         {'requests': 3, 'queue': 0})

    def test_missing_fields_are_omitted(self):
        cases = [
            ('', {}),
            ('\n\n', {}),
            ('# HELP llamacpp:requests_processing Current requests\n', {}),
            ('llamacpp:requests_processing 7\n', {'requests': 7}),
            ('llamacpp:requests_deferred 0\n', {'queue': 0}),
        ]
        for text, expected in cases:
            with self.subTest(text=text):
                self.assertEqual(voyage_counts.parse_metrics(text), expected)

    def test_ignores_other_metrics_and_comments(self):
        text = (
            '# HELP llamacpp:requests_processing requests currently processing\n'
            '# TYPE llamacpp:requests_processing gauge\n'
            '# llamacpp:requests_processing 99\n'
            '# llamacpp:requests_deferred 99\n'
            'llamacpp:requests_processing_total 41\n'
            'llamacpp:requests_processing_seconds 1.5\n'
            'llamacpp:requests_deferred_count 2\n'
            'other:requests_processing 8\n'
            'vllm:requests_processing 6\n'
            'requests_processing 5\n'
            'llamacpp:predicted_tokens_seconds 12.5\n'
            'llamacpp:requests_deferred 1\n'
            'llamacpp:requests_processing 4\n'
        )
        self.assertEqual(voyage_counts.parse_metrics(text),
                         {'requests': 4, 'queue': 1})

    def test_handles_surrounding_whitespace(self):
        text = '\n  llamacpp:requests_processing\t5  \nllamacpp:requests_deferred   2\n'
        self.assertEqual(voyage_counts.parse_metrics(text),
                         {'requests': 5, 'queue': 2})

    def test_parses_leading_zeros_and_large_ascii_decimals(self):
        self.assertEqual(
            voyage_counts.parse_metrics('llamacpp:requests_processing 0007\n'),
            {'requests': 7})
        for value in (MAX, MAX + 1, 10**40):
            with self.subTest(value=value):
                text = 'llamacpp:requests_deferred {}\n'.format(value)
                self.assertEqual(voyage_counts.parse_metrics(text),
                                 {'queue': value})

    def test_rejects_negative_fractional_and_non_decimal_values(self):
        bad_values = [
            '-1', '-0', '+1', '1.0', '1.5', '0.0', '.5', '1.', '1e3', '1E3',
            '0x10', 'NaN', 'nan', 'Inf', 'inf', '-inf', '1_000', '1,000',
            '\u0663', '\u00b2', '\uff11\uff12',
        ]
        for metric in ('llamacpp:requests_processing', 'llamacpp:requests_deferred'):
            for value in bad_values:
                with self.subTest(metric=metric, value=value):
                    text = '{} {}\n'.format(metric, value)
                    with self.assertRaises(ValueError):
                        voyage_counts.parse_metrics(text)

    def test_rejects_recognized_field_without_decimal_value(self):
        for metric in ('llamacpp:requests_processing', 'llamacpp:requests_deferred'):
            for text in (metric + '\n', metric + ' \n', metric + ' value\n'):
                with self.subTest(text=text):
                    with self.assertRaises(ValueError):
                        voyage_counts.parse_metrics(text)

    def test_rejects_duplicate_recognized_fields(self):
        cases = [
            'llamacpp:requests_processing 1\nllamacpp:requests_processing 1\n',
            'llamacpp:requests_processing 1\nllamacpp:requests_processing 2\n',
            'llamacpp:requests_deferred 0\nllamacpp:requests_deferred 4\n',
            ('llamacpp:requests_deferred 4\nllamacpp:requests_processing 2\n'
             'llamacpp:requests_deferred 4\n'),
        ]
        for text in cases:
            with self.subTest(text=text):
                with self.assertRaises(ValueError):
                    voyage_counts.parse_metrics(text)


class ProjectTests(unittest.TestCase):
    def test_accepts_matching_record_and_subsets_of_counts(self):
        self.assertEqual(voyage_counts.project(record(), pin(), NOW),
                         {'requests': 3, 'queue': 1})
        self.assertEqual(
            voyage_counts.project(record(counts={'requests': 3}), pin(), NOW),
            {'requests': 3})
        self.assertEqual(
            voyage_counts.project(record(counts={'queue': 0}), pin(), NOW),
            {'queue': 0})
        self.assertEqual(
            voyage_counts.project(record(counts={}), pin(), NOW), {})

    def test_count_boundaries_are_inclusive(self):
        for field in ('requests', 'queue'):
            for value in (0, 1, MAX):
                counts = {field: value}
                with self.subTest(field=field, value=value):
                    self.assertEqual(
                        voyage_counts.project(record(counts=counts), pin(), NOW),
                        counts)

    def test_rejects_out_of_range_and_non_exact_count_values(self):
        bad_values = [
            -1, MAX + 1, 10**20, True, False, 1.0, 0.0, 1.5, '1', None,
            [], {}, (1,),
        ]
        for field in ('requests', 'queue'):
            for value in bad_values:
                with self.subTest(field=field, value=value):
                    rec = record(counts={field: value})
                    self.assertEqual(voyage_counts.project(rec, pin(), NOW), {})

    def test_rejects_record_if_any_count_is_invalid(self):
        for bad in (-1, MAX + 1, True, 1.0, '1', None):
            with self.subTest(bad=bad):
                rec = record(counts={'requests': 2, 'queue': bad})
                self.assertEqual(voyage_counts.project(rec, pin(), NOW), {})
                rec = record(counts={'requests': bad, 'queue': 2})
                self.assertEqual(voyage_counts.project(rec, pin(), NOW), {})

    def test_rejects_unknown_count_keys(self):
        cases = [
            {'requests': 1, 'queue': 2, 'other': 3},
            {'requests': 1, 'queue': 2, 'tokens': 0},
            {'requests_processing': 1, 'queue': 2},
            {'Requests': 1, 'queue': 2},
            {'requests': 1, 'Queue': 2},
            {'queue': 2, 'extra': -1},
        ]
        for counts in cases:
            with self.subTest(counts=counts):
                self.assertEqual(
                    voyage_counts.project(record(counts=counts), pin(), NOW), {})

    def test_rejects_identity_mismatch_and_non_string_identities(self):
        for key in ('boot', 'pid', 'start'):
            with self.subTest(key=key, side='pin'):
                changed_pin = pin()
                changed_pin[key] = changed_pin[key] + '-other'
                self.assertEqual(
                    voyage_counts.project(record(), changed_pin, NOW), {})
            with self.subTest(key=key, side='record'):
                changed_record = record()
                changed_record[key] = changed_record[key] + '-other'
                self.assertEqual(
                    voyage_counts.project(changed_record, pin(), NOW), {})
            for bad in (17, 4242, None, True, [], {}):
                with self.subTest(key=key, side='record', bad=bad):
                    changed_record = record()
                    changed_record[key] = bad
                    self.assertEqual(
                        voyage_counts.project(changed_record, pin(), NOW), {})
                with self.subTest(key=key, side='pin', bad=bad):
                    changed_pin = pin()
                    changed_pin[key] = bad
                    self.assertEqual(
                        voyage_counts.project(record(), changed_pin, NOW), {})
        with self.subTest(case='no numeric coercion'):
            self.assertEqual(
                voyage_counts.project(record(pid='42'), pin(pid='042'), NOW), {})

    def test_rejects_missing_identity_or_required_record_fields(self):
        for key in ('boot', 'pid', 'start'):
            with self.subTest(key=key, side='pin'):
                changed_pin = pin()
                del changed_pin[key]
                self.assertEqual(
                    voyage_counts.project(record(), changed_pin, NOW), {})
            with self.subTest(key=key, side='record'):
                changed_record = record()
                del changed_record[key]
                self.assertEqual(
                    voyage_counts.project(changed_record, pin(), NOW), {})
        for key in ('at', 'counts'):
            with self.subTest(key=key, side='record'):
                changed_record = record()
                del changed_record[key]
                self.assertEqual(
                    voyage_counts.project(changed_record, pin(), NOW), {})

    def test_rejects_malformed_containers(self):
        for bad in (None, [], 'record', 17, True, ()):
            with self.subTest(bad=bad):
                self.assertEqual(voyage_counts.project(bad, pin(), NOW), {})
                self.assertEqual(voyage_counts.project(record(), bad, NOW), {})
                self.assertEqual(
                    voyage_counts.project(record(counts=bad), pin(), NOW), {})

    def test_timestamp_freshness_boundaries(self):
        self.assertEqual(
            voyage_counts.project(record(at=NOW), pin(), NOW),
            {'requests': 3, 'queue': 1})
        self.assertEqual(
            voyage_counts.project(record(at=1000.0), pin(), 1008.0),
            {'requests': 3, 'queue': 1})
        for now in (1008.0001, 1008.1, 1009.0, 2000.0):
            with self.subTest(now=now):
                self.assertEqual(
                    voyage_counts.project(record(at=1000.0), pin(), now), {})
        for at in (1000.0001, 1000.1, 1001.0, 2000.0):
            with self.subTest(at=at):
                self.assertEqual(
                    voyage_counts.project(record(at=at), pin(), 1000.0), {})

    def test_rejects_malformed_timestamps(self):
        bad_times = [None, '1000', True, False, [], {}, float('nan'),
                     float('inf'), float('-inf')]
        for bad in bad_times:
            with self.subTest(field='at', bad=bad):
                self.assertEqual(
                    voyage_counts.project(record(at=bad), pin(), NOW), {})
            with self.subTest(field='now', bad=bad):
                self.assertEqual(
                    voyage_counts.project(record(), pin(), bad), {})


if __name__ == '__main__':
    unittest.main()
