"""Isolated Windows archive tests; no real user keys, network or system services."""
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from cryptography.exceptions import InvalidTag
import archive_releases as releases
from archive_vault import seal, restore, sealed_name


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.key = b'k'*32
        self.data = b'safe test payload'*123456
        self.item = dict(path='/opt/app/backups/archive.tgz',
                         size=len(self.data), sha256=hashlib.sha256(self.data).hexdigest(),
                         mode=0o600,uid=0,gid=0,mtime=1700000000000000000)
        self.archive = self.root/sealed_name(self.item)
        (self.root/'key.dpapi').write_bytes(b'fake')

    def test_roundtrip(self):
        seal(self.key,self.item,io.BytesIO(self.data),self.archive)
        self.assertNotIn(self.data[:150],self.archive.read_bytes())
        dest = self.root/'restored'
        restore(self.key,self.item,self.archive,dest)
        self.assertEqual(self.data,dest.read_bytes())
        with self.assertRaises(FileExistsError):
            restore(self.key,self.item,self.archive,dest)

    def test_restoring_cannot_use_another_path(self):
        seal(self.key,self.item,io.BytesIO(self.data),self.archive)
        with self.assertRaises(InvalidTag):
            restore(self.key,dict(self.item,path='/other'),self.archive,self.root/'wrong')
        self.assertFalse((self.root/'wrong').exists())

    def test_truncation_or_different_input_leaves_no_copy(self):
        for data in (b'short',b'X'*len(self.data)):
            with self.assertRaises((OSError,ValueError)):
                seal(self.key,self.item,io.BytesIO(data),self.archive)
            self.assertEqual([p.name for p in self.root.iterdir()],['key.dpapi'])

    def test_damaged_copy_never_sends_a_receipt(self):
        seal(self.key,self.item,io.BytesIO(self.data),self.archive)
        damaged=bytearray(self.archive.read_bytes())
        damaged[-1]^=1
        self.archive.write_bytes(damaged)
        with patch.object(releases,'dpapi_key',return_value=self.key), \
             patch.object(releases,'remote',return_value=json.dumps([self.item])) as remote:
            with self.assertRaises(InvalidTag):
                releases.archive([],self.root)
            self.assertEqual(remote.call_count,1)

    def test_restore_command(self):
        seal(self.key,self.item,io.BytesIO(self.data),self.archive)
        (self.root/(self.archive.name+'.json')).write_text(json.dumps(self.item))
        dest=self.root/'recovery'
        releases.recover(self.root,dest,self.key)
        self.assertEqual((dest/'opt/app/backups/archive.tgz').read_bytes(),self.data)

    def test_complete_repeated_copy_uses_same_object(self):
        seal(self.key,self.item,io.BytesIO(self.data),self.archive)
        inventory=json.dumps([self.item])
        with patch.object(releases,'dpapi_key',return_value=self.key), \
             patch.object(releases,'remote',side_effect=[inventory,'1',inventory,'1']) as remote:
            for _ in range(2):
                releases.archive([],self.root)
            self.assertEqual(remote.call_count,4)
        self.assertEqual(len(list(self.root.glob('*.gcm'))),1)


if __name__ == '__main__':
    unittest.main()
