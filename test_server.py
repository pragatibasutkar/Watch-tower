import sqlite3
import unittest
from unittest.mock import patch, Mock
import server


class MonitorTests(unittest.TestCase):
    def test_url_limits(self):
        for url in ["http://example.org", "https://user@example.org", "https://example.org/?key=x"]:
            with self.assertRaises(ValueError):
                server.endpoint(url)
        self.assertEqual(server.probe("https://127.0.0.1")[0], "Blocked")

    @patch("server.socket.gethostbyname", return_value="1.1.1.1")
    @patch("server.subprocess.run")
    def test_classification(self, run, dns):
        for output, status in [("200 0.1","Healthy"), ("204 2","Slow"), ("503 0.2","Failed")]:
            run.return_value = Mock(returncode=0, stdout=output)
            self.assertEqual(server.probe("https://example.org")[0], status)
        run.return_value = Mock(returncode=28)
        self.assertIn("Timeout", server.probe("https://example.org")[2])

    def test_recovery(self):
        with patch.object(server, "db", sqlite3.connect(":memory:")) as db:
            db.executescript("CREATE TABLE apps(id); INSERT INTO apps VALUES(1); CREATE TABLE checks(app,at,status,ms,detail);")
            with patch.object(server, "probe", side_effect=[("Failed", 10, "HTTP 503"), ("Healthy", 12, "HTTP 200")]):
                server.check((1, "test"))
                server.check((1, "test"))
            self.assertEqual(db.execute("SELECT status FROM checks ORDER BY rowid").fetchall(), [("Failed",), ("Healthy",)])
