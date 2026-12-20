"""Check production Firebase credentials and the default Hosting site using a read-only API."""
import json
import os
import re
import sys

from google.auth.exceptions import GoogleAuthError
from google.auth.transport.requests import AuthorizedSession
from google.oauth2.service_account import Credentials
from requests.exceptions import RequestException


def verify(project_id, service_account_json):
    if not re.fullmatch(r"[a-z][a-z0-9-]{4,28}[a-z0-9]", project_id) or project_id == "norythia-2453c":
        sys.exit("Set FIREBASE_PROJECT_ID to the separate AI Photo Coach project.")

    try:
        info = json.loads(service_account_json)
    except ValueError:
        sys.exit("Set FIREBASE_SERVICE_ACCOUNT to the service account JSON.")
    if not isinstance(info, dict) or info.get("project_id") != project_id:
        sys.exit("The service account must belong to the AI Photo Coach project.")
    if info.get("type") != "service_account" or info.get("token_uri") != "https://oauth2.googleapis.com/token":
        sys.exit("Use a Google Cloud service account JSON key.")

    try:
        credentials = Credentials.from_service_account_info(
            info, scopes=["https://www.googleapis.com/auth/firebase.readonly"]
        )
        with AuthorizedSession(credentials) as session:
            result = session.get(
                f"https://firebasehosting.googleapis.com/v1beta1/projects/{project_id}/sites/{project_id}",
                timeout=20,
                allow_redirects=False,
            )
    except (ValueError, GoogleAuthError, RequestException):
        sys.exit("Firebase authentication failed. Check the service account key and its project permissions.")

    if result.status_code != 200:
        sys.exit(f"Firebase Hosting site check failed (HTTP {result.status_code}). Check Hosting and access permissions.")
    if result.json().get("defaultUrl") != f"https://{project_id}.web.app":
        sys.exit("Firebase returned a different default Hosting URL.")
    print("Firebase authentication and the default Hosting site are verified.")


if __name__ == "__main__":
    verify(os.environ.get("FIREBASE_PROJECT_ID", ""), os.environ.get("FIREBASE_SERVICE_ACCOUNT", ""))
