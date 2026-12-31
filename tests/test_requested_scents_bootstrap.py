"""Test the Worker's one-time scent backfill against real SQLite triggers."""
import json
import re
import unittest
from pathlib import Path
from test_requested_scents import NEW_PRODUCTS, database, V2_IDS

ROOT = Path(__file__).resolve().parents[1]
SOURCE = (ROOT / 'worker/bootstrap.ts').read_text()
INSERT = re.search(r'const inserts = NEW_PRODUCTS\.map\(\(p\) => db\.prepare\(`(.*?)`\)', SOURCE, re.S).group(1)
STOCK = re.search(r'const starterStock = REQUESTED_SCENTS_V2\.map\(\(p\) => db\.prepare\(\s*"(.*?)" \+\s*"(.*?)"\s*\)', SOURCE, re.S)
GENDER = re.search(r'const REQUESTED_GENDER_FIXES[^=]*= \[(.*?)\];', SOURCE, re.S)
MARKER = "INSERT INTO store_meta(key, value) VALUES ('requested_scents_v3', '1') ON CONFLICT(key) DO UPDATE SET value=excluded.value"
V2_PRODUCTS = [p for p in NEW_PRODUCTS if p['id'] in V2_IDS]
STOCK_SQL = ("UPDATE inventory SET quantity = 5 WHERE quantity = 0 AND product_id = ? "
             "AND EXISTS (SELECT 1 FROM products WHERE products.id = inventory.product_id AND products.data = ?)")
GENDER_SQL = ("UPDATE products SET data = json_set(data, '$.gender', ?), updated_at = CURRENT_TIMESTAMP "
              "WHERE id = ? AND archived = 0 AND json_valid(data) AND json_extract(data, '$.gender') IS NOT ?")
GENDER_FIXES = [('madawi', 'unisex'), ('hugo-black', 'men')]


def backfill(db):
    with db:
        for p in NEW_PRODUCTS:
            db.execute(INSERT, (p['id'], p['slug'], p['category'], json.dumps(p), p['id'], p['slug'], p['name']['en'], p['name']['ar']))
        # Mirror the bootstrap starter-stock and gender-fix steps.
        for p in V2_PRODUCTS:
            db.execute(STOCK_SQL, (p['id'], json.dumps(p)))
        for pid, gender in GENDER_FIXES:
            db.execute(GENDER_SQL, (gender, pid, gender))
        db.execute(MARKER)


class ScentBootstrapTests(unittest.TestCase):
    def test_source_uses_v3_marker_and_ships_starter_stock(self):
        self.assertIsNotNone(STOCK, 'bootstrap must define the starter-stock UPDATE template')
        self.assertEqual(' '.join((STOCK.group(1) + ' ' + STOCK.group(2)).split()), STOCK_SQL)
        self.assertIsNotNone(GENDER, 'bootstrap must define the owner-requested gender fixes')
        fixes = re.findall(r'\["([a-z-]+)",\s*"([a-z]+)"\]', GENDER.group(1))
        self.assertEqual(fixes, GENDER_FIXES, 'the gender-fix list matches the owner request')
        self.assertIn(GENDER_SQL.split(' IS NOT ')[0].strip()[:60], ' '.join(SOURCE.split()))
        self.assertEqual(SOURCE.count("requested_scents_v3"), 3)
        self.assertNotIn("requested_scents_v1", SOURCE)
        self.assertNotIn("requested_scents_v2'", SOURCE, 'the gating marker is v3, not v2')
        self.assertIn('REQUESTED_SCENTS_V2', SOURCE, 'the second-batch list keeps its constant name')
        for pid in ['black-afgano', 'lacoste-white', 'bleu-chanel', 'yara-candy', 'pink-sugar', 'hugo-black']:
            self.assertIn(f'"{pid}"', SOURCE)

    def test_existing_custom_products_and_archived_products_are_preserved(self):
        db = database()
        self.addCleanup(db.close)
        owner = json.dumps({'name': {'en': 'One Million', 'ar': 'وان مليون'}, 'sizes': [{'ml': 50, 'price': 37}]})
        archived = json.dumps({'name': {'en': 'Khamrah', 'ar': 'خمرة'}, 'sizes': [{'ml': 50, 'price': 45}]})
        db.execute('INSERT INTO products(id,slug,category_id,data) VALUES(?,?,?,?)', ('owner-one', 'owner-one', 'woody', owner))
        db.execute('INSERT INTO products(id,slug,category_id,data,archived) VALUES(?,?,?,?,1)', ('khamrah', 'khamrah', 'oriental', archived))
        db.execute("UPDATE inventory SET quantity=9 WHERE product_id='owner-one'")
        db.commit()
        backfill(db)
        self.assertEqual(db.execute('SELECT count(*) FROM products').fetchone()[0], 14)
        self.assertEqual(db.execute("SELECT data FROM products WHERE id='owner-one'").fetchone()[0], owner)
        self.assertEqual(db.execute("SELECT data,archived FROM products WHERE id='khamrah'").fetchone(), (archived, 1))
        self.assertIsNone(db.execute("SELECT id FROM products WHERE id='one-million'").fetchone())
        self.assertEqual(db.execute("SELECT quantity FROM inventory WHERE product_id='owner-one'").fetchone()[0], 9)
        self.assertEqual(db.execute("SELECT count(*) FROM inventory WHERE product_id NOT IN ('owner-one','khamrah') AND quantity=0").fetchone()[0], 18)
        self.assertEqual(db.execute("SELECT count(*) FROM inventory WHERE quantity=5 AND product_id IN ('black-afgano','lacoste-white','bleu-chanel','yara-candy','pink-sugar','hugo-black')").fetchone()[0], 12)
        self.assertEqual(db.execute("SELECT value FROM store_meta WHERE key='requested_scents_v3'").fetchone()[0], '1')

    def test_marker_prevents_reinsertion_and_preserves_edits(self):
        db = database()
        self.addCleanup(db.close)
        backfill(db)
        db.execute("UPDATE products SET data=json_set(data,'$.price',77) WHERE id='one-million'")
        db.execute("UPDATE products SET data=json_set(data,'$.price',230) WHERE id='black-afgano'")
        db.execute("DELETE FROM inventory WHERE product_id='invictus'")
        db.execute("DELETE FROM products WHERE id='invictus'")
        db.commit()
        backfill(db)
        self.assertIsNone(db.execute("SELECT id FROM products WHERE id='invictus'").fetchone())
        self.assertEqual(db.execute("SELECT json_extract(data,'$.price') FROM products WHERE id='one-million'").fetchone()[0], 77)
        self.assertEqual(db.execute("SELECT json_extract(data,'$.price') FROM products WHERE id='black-afgano'").fetchone()[0], 230)

    def test_conflicting_slug_does_not_overwrite(self):
        db = database()
        self.addCleanup(db.close)
        custom = json.dumps({'name': {'en': 'Custom', 'ar': 'خاص'}, 'sizes': []})
        db.execute('INSERT INTO products(id,slug,category_id,data) VALUES(?,?,?,?)', ('custom', 'madawi', 'floral', custom))
        db.commit()
        backfill(db)
        self.assertEqual(db.execute("SELECT data FROM products WHERE id='custom'").fetchone()[0], custom)
        self.assertIsNone(db.execute("SELECT id FROM products WHERE id='madawi'").fetchone())

    def test_owner_edited_second_batch_product_never_loses_stock_or_data(self):
        db = database()
        self.addCleanup(db.close)
        # The owner already created their own Black Afgano before this deploy.
        owner = json.dumps({'name': {'en': 'Black Afgano', 'ar': 'بلاك أفغانو'}, 'sizes': [{'ml': 30, 'price': 250}]})
        db.execute('INSERT INTO products(id,slug,category_id,data) VALUES(?,?,?,?)', ('black-afgano', 'black-afgano', 'oriental', owner))
        db.execute("UPDATE inventory SET quantity=2 WHERE product_id='black-afgano' AND size=30")
        db.commit()
        backfill(db)
        self.assertEqual(db.execute("SELECT data FROM products WHERE id='black-afgano'").fetchone()[0], owner)
        self.assertEqual(db.execute("SELECT quantity FROM inventory WHERE product_id='black-afgano' AND size=30").fetchone()[0], 2)

    def test_v3_gender_fixes_reach_stores_that_already_ran_v2(self):
        db = database()
        self.addCleanup(db.close)
        # Live store: both batches inserted, v2 marker set, owner edited prices.
        with db:
            for p in NEW_PRODUCTS:
                db.execute(INSERT, (p['id'], p['slug'], p['category'], json.dumps(p), p['id'], p['slug'], p['name']['en'], p['name']['ar']))
            db.execute("UPDATE products SET data=json_set(data,'$.price',230) WHERE id='madawi'")
            db.execute("INSERT INTO store_meta(key,value) VALUES('requested_scents_v2','1')")
        backfill(db)
        self.assertEqual(db.execute("SELECT json_extract(data,'$.gender') FROM products WHERE id='madawi'").fetchone()[0], 'unisex')
        self.assertEqual(db.execute("SELECT json_extract(data,'$.gender') FROM products WHERE id='hugo-black'").fetchone()[0], 'men')
        self.assertEqual(db.execute("SELECT json_extract(data,'$.price') FROM products WHERE id='madawi'").fetchone()[0], 230, 'owner pricing stays untouched')
        self.assertEqual(db.execute("SELECT json_extract(data,'$.gender') FROM products WHERE id='khamrah'").fetchone()[0], 'unisex', 'already-correct genders pass through unchanged')
        self.assertEqual(db.execute("SELECT count(*) FROM products").fetchone()[0], 14, 'no duplicates')


if __name__ == '__main__':
    unittest.main()
