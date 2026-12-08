"""Lifts CTFd's per-address rate limits (login, registration, password reset and so on),
which count everyone behind one shared address together. CTFd has no setting for this,
so its counter is cleared before it is read. CTFD_IP_RATE_LIMITS=on keeps the limits.
The limit on wrong flags is per account and is not affected."""

import os

from flask import request

from CTFd.cache import cache
from CTFd.utils.user import get_ip


def load(app):
    if os.environ.get("CTFD_IP_RATE_LIMITS") == "on":
        return

    @app.before_request
    def forget_address_count():
        # the key CTFd.utils.decorators.ratelimit builds; check it when upgrading CTFd
        cache.delete(f"rl:{get_ip()}:{request.endpoint}")
