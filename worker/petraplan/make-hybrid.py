import sys
from decimal import Decimal
from pathlib import Path
import fitz
sys.path.insert(0, str(Path(__file__).parent / "engine"))
from backend.ingestion.invoice import project_invoice

xml = sys.stdin.buffer.read(8 * 1024 * 1024 + 1)
if not xml or len(xml) > 8 * 1024 * 1024:
    raise SystemExit(2)
projection = project_invoice(xml)
assert projection["syntax"] == "CII"
value = projection["fields"]["BT-115"]
assert value["status"] == "observed" and len(value["values"]) == 1
amount = Decimal(value["values"][0]["original"]) + Decimal(sys.argv[1])
doc = fitz.open()
page = doc.new_page()
page.insert_text((72, 100), f"Zahlbetrag: {amount:.2f} EUR", fontsize=24)
doc.embfile_add("factur-x.xml", xml)
sys.stdout.buffer.write(doc.tobytes())
