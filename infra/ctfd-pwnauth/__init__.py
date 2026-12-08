"""Tells the proxy in front of /pwn/ who is connecting: 204 with the user's ID, for a
login session or an access token. nginx cannot read that from CTFd's API, which only
puts it in the response body."""

from CTFd.utils import get_config
from CTFd.utils.user import authed, get_current_user, is_admin


def load(app):
    @app.route("/plugins/pwnauth")
    def pwnauth():
        if not authed():
            return "", 401
        user = get_current_user()
        if user.banned or (get_config("verify_emails") and not user.verified and not is_admin()):
            return "", 403
        return "", 204, {"X-Ctf-User": str(user.id)}
