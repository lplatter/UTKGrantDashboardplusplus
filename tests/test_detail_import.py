"""Manual detail uploads: large bodies, validation, atomicity and PI isolation."""
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from http.server import ThreadingHTTPServer
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import dashboard
import detail_import

HEADER = b'P_PROJECT,PROJ_NUMBER,L_EXP_COST,NL_EXP_COST\n'
ROW = b'SPN900001,SPN900001,10,20\n'


class DetailUpload(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.data = Path(self.temp.name)

    def upload(self, body=HEADER + ROW, name='detail.csv', **kwargs):
        return detail_import.import_stream(io.BytesIO(body), kwargs.get('length', len(body)),
                                          name, self.data, {'SPN900001'})

    def test_private_atomic_import_and_content_deduplication(self):
        first = self.upload()
        self.assertEqual(first['status'], 'imported')
        self.assertEqual(first['projectCount'], 1)
        self.assertEqual((self.data / 'detail.csv').stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.upload(name='renamed.csv')['status'], 'unchanged')
        second = self.upload(HEADER + ROW.replace(b'10,20', b'11,20'))
        self.assertEqual(second['name'], 'detail (2).csv')
        self.assertEqual((self.data / 'detail.csv').read_bytes(), HEADER + ROW)
        self.assertFalse(list(self.data.glob('.detail-upload-*')))

    def test_invalid_uploads_leave_saved_data_untouched(self):
        self.upload()
        for body in (b'<html>Login</html>', b'PROJ_NUMBER,CAT,BUD_COST,EXP_COST\nSPN900001,Travel,10,2\n',
                     HEADER + ROW.replace(b'SPN900001', b'SPN900002'), HEADER + b'"unterminated',
                     HEADER + b'SPN900001,SPN900001,1\n', HEADER):
            with self.subTest(body=body[:40]), self.assertRaises(ValueError):
                self.upload(body)
            self.assertEqual([p.name for p in self.data.iterdir()], ['detail.csv'])
        with self.assertRaisesRegex(ValueError, 'interrupted'):
            self.upload(length=9999)
        for name in ('../outside.csv', 'bad\\path.csv', '.hidden.csv', 'report.xlsx'):
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.upload(name=name)
        with self.assertRaises(ValueError):
            self.upload(length=detail_import.MAX_BYTES + 1)

    def test_utf16_export(self):
        body = (HEADER + ROW).decode().encode('utf-16')
        self.assertEqual(self.upload(body)['status'], 'imported')

    def test_route_accepts_large_upload_into_selected_profile_without_inbox(self):
        (self.data / 'Demo').mkdir()
        server = ThreadingHTTPServer(('127.0.0.1', 0), dashboard.make_handler(self.data))
        Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base = 'http://127.0.0.1:%d' % server.server_address[1]
        body = HEADER + ROW * 100000
        self.assertGreater(len(body), dashboard.MAX_CONFIG_BYTES)
        request = Request(base + '/api/detail-import?pi=Demo&name=detail.csv', data=body,
                          headers={'Content-Type': 'application/octet-stream'})
        with urlopen(request) as response:
            self.assertEqual(json.load(response)['status'], 'imported')
        self.assertTrue((self.data / 'Demo/detail.csv').is_file())
        self.assertFalse((self.data / 'detail.csv').exists())
        request = Request(base + '/api/detail-import?name=detail.csv', data=HEADER + ROW,
                          headers={'Origin': 'https://untrusted.example'})
        with self.assertRaises(HTTPError) as error:
            urlopen(request)
        self.assertEqual(error.exception.code, 403)
        self.assertFalse((self.data / 'detail.csv').exists())


if __name__ == '__main__':
    unittest.main()
