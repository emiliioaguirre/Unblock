# lives on Modal, one relay per region: `modal deploy relay/modal_app.py`
import pathlib
import modal

SITE = "https://unblock.emilioaguirre.dev"
APP = "unblock-relay"
REGIONS = ["us-east", "eu-west", "eu-south", "eu-north", "me", "kr", "mx"]
# the first source stays awake, the others cost nothing until someone picks them
AWAKE = {"us-east"}

app = modal.App(APP)
root = pathlib.Path(__file__).resolve().parent.parent
image = modal.Image.from_registry("node:22-trixie-slim", add_python="3.12")
if modal.is_local():
    for f in sorted((root / "docker").glob("*.mjs")):
        image = image.add_local_file(f, f"/relay/{f.name}")
    image = image.add_local_file(root / "worker.js", "/relay/worker.mjs")


def relay(region):
    def serve():
        import os
        import subprocess
        import modal

        settings = {
            "PUBLIC_ORIGIN": modal.Function.from_name(APP, f"relay-{region}").get_web_url(),
            "RELAY_PORT": "8788",
            "ALLOWED_ORIGINS": SITE,
            "LIVE_SOURCE": "twitch",
            "PLAYLISTS_ONLY": "1",
            "NTFY_WORKER": "",
            "STATS_WORKER": "",
        }
        subprocess.Popen(["node", "/relay/relay.mjs"], env={**os.environ, **settings})

    web = modal.web_server(8788, startup_timeout=30, label=f"unblock-{region}")(serve)
    return app.function(
        name=f"relay-{region}",
        image=image,
        region=region,
        cpu=0.125,
        memory=256,
        min_containers=1 if region in AWAKE else 0,
        max_containers=1,
        scaledown_window=300,
        serialized=True,
    )(modal.concurrent(max_inputs=500)(web))


for r in REGIONS:
    relay(r)
