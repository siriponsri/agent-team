from unittest import TestCase
from unittest.mock import patch
import teamctl as ctl

class EdgeTests(TestCase):
    def setUp(self):
        self.secrets={"TEAM_JOB_TOKEN":"job-secret", "OWNER_TOKEN":"owner-secret"}
        roles=["main","planner","coder","reviewer"]
        self.data={
            ("jobs",None):(401,{}),
            ("admin/model-aliases","job-secret"):(403,{}),
            ("capabilities","job-secret"):(200,dict(mode="qml",protocol="agent-team.runner.v1")),
            ("admin/model-aliases","owner-secret"):(200,dict(items=[dict(alias=r,profile_id="coding") for r in roles])),
            ("resources","owner-secret"):(200,dict(provider="pi",profiles=[dict(alias=r,digest="a"*64,admitted=True) for r in roles]))
        }

    def verify(self):
        return ctl.smoke_control("https://example.invalid",self.secrets,"coding",lambda route,key:self.data[route,key])

    def test_auth_and_live_roles(self):
        result=self.verify()
        self.assertEqual(result["aliases"],4)
        self.assertNotIn("secret",str(result))
        for request in [("jobs",None),("admin/model-aliases","job-secret")]:
            with patch.dict(self.data,{request:(200,{})}):
                with self.assertRaises(ctl.Block):
                    self.verify()
        self.data["resources","owner-secret"][1]["profiles"][0]["admitted"]=False
        with self.assertRaisesRegex(ctl.Block,"RESOURCE_NOT_ADMITTED"):
            self.verify()

    def test_profile_and_mode(self):
        self.data["capabilities","job-secret"][1]["mode"]="fixture"
        with self.assertRaisesRegex(ctl.Block,"CODING_PROTOCOL"):
            self.verify()
        self.data["capabilities","job-secret"][1]["mode"]="qml"
        self.data["admin/model-aliases","owner-secret"][1]["items"].pop()
        with self.assertRaisesRegex(ctl.Block,"ALIAS_MISMATCH"):
            self.verify()

    def test_profile_selected_before_install(self):
        d=ctl.QML.__new__(ctl.QML)
        d.profile="undeclared"
        d.qa=ctl.SOURCE/"gpu/probe.example.json"
        d.models=["qwen3-coder-30b"]
        with patch.object(d,"network"),patch.object(d,"check_disk") as disk:
            with self.assertRaisesRegex(ctl.Block,"PROFILE_NOT_IN_TEXT_PLAN"):
                d.proposal()
            disk.assert_not_called()
