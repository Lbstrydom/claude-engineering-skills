#!/bin/bash
# Start the rig's private Docker daemon and keep the container alive while it runs. If the daemon dies, so does the rig.
set -eu
rm -f /var/run/docker.pid
exec dockerd --host=unix:///var/run/docker.sock --data-root=/var/lib/docker --log-level=warn
