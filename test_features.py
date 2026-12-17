import json
import os
import threading
import unittest
from base64 import b64encode
from http.client import HTTPConnection
from unittest.mock import patch
import sqlite3

import integrations as api
import server


class Features(unittest.TestCase):
    def test_public_boundary_and_events(self):
        db = sqlite3.connect(":memory:", check_same_thread=False)
        self.addCleanup(db.close)
        server.db.backup(db)
        db.executescript("""DELETE FROM apps; DELETE FROM checks; DELETE FROM events;
            INSERT INTO apps VALUES(9,'Shop','https://shop.example.org/health');
            INSERT INTO checks VALUES(9, 888,'Slow',2000,'HTTP 200');""")
        with patch.object(server, "db", db), server.ThreadingHTTPServer(("127.0.0.1",0),server.PublicHandler) as http:
            threading.Thread(target=http.serve_forever,daemon=True).start()
            try:
                def call(path,origin=None):
                    client=HTTPConnection(*http.server_address)
                    if origin:
                        client.request("POST",path,json.dumps(dict(kind="TypeError",line=27)),{"Origin":origin,"X-Tower":"1"})
                    else:
                        client.request("GET",path)
                    response=client.getresponse()
                    return response.status,json.load(response)
                self.assertEqual(call("/apps")[0],404)
                self.assertEqual(call("/assist","https://shop.example.org")[0],403)
                self.assertEqual(call("/status.json")[1],[["Shop","Slow",888]])
                self.assertEqual(call("/events/9","https://other.example.org")[0],403)
                self.assertEqual(call("/events/9","https://shop.example.org")[0],200)
                self.assertEqual(db.execute("SELECT kind,line FROM events").fetchone(),("TypeError",27))
            finally:
                http.shutdown()

    @patch.dict(os.environ,OPENAI_API_KEY="test",TOWER_FILE="app.py",TOWER_REPO="example/project")
    @patch.object(api,"ai",return_value=dict(analysis="Check units",before="5",after="50"))
    @patch.object(api,"github")
    def test_review_then_draft(self,github,ai):
        github.side_effect=[dict(default_branch="main"),dict(sha="base"),
            dict(sha="file",content=b64encode(b"limit=5\n").decode()),{},{},dict(html_url="draft")]
        edit=api.prepare({})
        self.assertIn("+limit=50",edit["text"])
        self.assertEqual(github.call_count,3)
        self.assertEqual(api.publish(edit["key"])["text"],"draft")
        self.assertTrue(github.call_args.args[1]["draft"])
        with self.assertRaises(ValueError):
            api.publish(edit["key"])

    @patch.dict(os.environ,WA_TOKEN="test",WA_PHONE_ID="123",WA_TO="123",WA_TEMPLATE="alert")
    @patch.object(api,"request")
    def test_alert(self,request):
        api.notify("Shop","Slow")
        self.assertEqual(request.call_args.args[2]["template"]["components"][0]["parameters"][1]["text"],"Slow")
