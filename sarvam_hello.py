"""Makes one Sarvam chat call. Reads SARVAM_API_KEY from the environment or .env."""
import os
import sys
from pathlib import Path

from sarvamai import SarvamAI

for line in Path(__file__).with_name(".env").read_text(encoding="utf-8").splitlines():
    name, _, value = line.partition("=")
    if name.strip() == "SARVAM_API_KEY" and value.strip():
        os.environ.setdefault("SARVAM_API_KEY", value.strip().strip("\"'"))

if not os.environ.get("SARVAM_API_KEY"):
    sys.exit("Add your key after SARVAM_API_KEY= in .env, save the file and run this again.")

client = SarvamAI(api_subscription_key=os.environ["SARVAM_API_KEY"])
response = client.chat.completions_v2(
    model="sarvam-105b-conversations",
    messages=[{"role": "user", "content": "Say hello in Marathi in one short sentence."}],
)
sys.stdout.reconfigure(encoding="utf-8")
print(response.choices[0].message.content)
