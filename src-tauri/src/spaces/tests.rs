use super::*;

fn item(name: &str) -> Space {
    Space {
        name: name.to_string(),
        memory_tokens: default_tokens(),
        ..Default::default()
    }
}

#[test]
fn membership_is_private_and_changes_are_revision_checked() {
    let root = std::env::temp_dir().join(crate::chief::types::short_id("spaces-private"));
    let book = change(&root, "project-a", Some(0), |book| {
        let id = book.save(item("UI"))?;
        book.assign("a", Some(&id))
    })
    .unwrap();
    assert_eq!(book.revision, 1);
    assert_eq!(
        load(&root, "project-a").unwrap().members["a"],
        book.spaces[0].id
    );
    assert!(load(&root, "project-b").unwrap().spaces.is_empty());
    assert!(change(&root, "project-a", Some(0), |_| Ok(())).is_err());
    assert!(change(&root, "project-a", Some(1), |b| b
        .save(item("uI"))
        .map(drop))
    .is_err());
    assert!(change(&root, "project-a", Some(1), |b| b.assign("b", Some("fake"))).is_err());
    let path = private_path(&root, "project-a").unwrap();
    std::fs::write(&path, "version = 2\ninvalid").unwrap();
    assert!(change(&root, "project-a", None, |_| Ok(())).is_err());
    assert_eq!(
        std::fs::read_to_string(path).unwrap(),
        "version = 2\ninvalid"
    );
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn interrupted_first_group_save_respects_project_identity() {
    let root = std::env::temp_dir().join(crate::chief::types::short_id("group-tmp"));
    let path = private_path(&root, "p").unwrap();
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let stage = path.with_extension("toml.tmp");
    let mut other = Book::new("other");
    other.save(item("Other")).unwrap();
    std::fs::write(&stage, toml::to_string_pretty(&other).unwrap()).unwrap();
    assert!(load(&root, "p").is_err());
    assert!(stage.exists() && !path.exists());
    let mut book = Book::new("p");
    book.save(item("UI")).unwrap();
    std::fs::write(&stage, toml::to_string_pretty(&book).unwrap()).unwrap();
    assert_eq!(load(&root, "p").unwrap().spaces[0].name, "UI");
    assert!(path.exists() && !stage.exists());
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn groups_do_not_change_the_root_or_promote_server_grants() {
    for path in [
        r"C:\temp",
        "//server/f",
        "../x",
        "a/./x",
        ".MARIONETTE/x",
        "t/.. /x",
        "assets\nfile",
    ] {
        assert!(relative_paths(vec![path.into()]).is_err(), "{path}");
    }
    let mut group = item("菜单");
    group.focus_paths = vec![r"Assets\UI\".into(), "Assets/UI".into()];
    group.normalize().unwrap();
    assert_eq!(group.focus_paths, vec!["Assets/UI"]);
    assert!(group.brief().contains("Assets/UI"));
    let mut selection = crate::context_inventory::ContextSelection::default();
    selection.mcp_servers.insert("ok".into(), true);
    group.mcp_overrides.insert("unapproved".into(), true);
    group.mcp_overrides.insert("ok".into(), false);
    group.apply_to(&mut selection);
    assert!(!selection.is_enabled("mcp", "ok"));
    assert!(!selection.is_enabled("mcp", "unapproved"));
    assert!(private_path(Path::new("."), "../desk").is_err());
    assert!(serde_json::from_str::<Space>(r#"{"name":"Demo","apiKey":"s"}"#).is_err());
}

#[test]
fn reviewed_notes_can_never_configure_routes_or_tools() {
    assert!(commands::parse_draft(
        r#"{"instructions":"ok","focusPaths":[],"referenceFiles":[],"bridge":{}}"#
    )
    .is_err());
    assert!(commands::parse_draft(
        r#"{"instructions":"ok","focusPaths":["../other"],"referenceFiles":[]}"#
    )
    .is_err());
    assert!(commands::parse_draft(
        r#"```json
{"instructions":"ok","focusPaths":["Assets/UI"],"referenceFiles":["docs/STYLE.md"]}
```"#
    )
    .is_ok());
}

#[test]
fn saved_source_wins_over_native_fallback_without_mixing_up_account_or_wire_id() {
    let mut space = item("Art");
    space.default_model = Some("native-placeholder".to_string());
    assert_eq!(
        space.initial_model("opencode").unwrap().as_deref(),
        Some("native-placeholder")
    );
    space.bridge = Some(BridgeSelection {
        entry_id: "engine".into(),
        model_id: "source-a/model".into(),
    });
    for (agent, expected) in [
        ("opencode", "marionette/source-a/model"),
        ("deepseek", "marionette::source-a/model"),
        ("zcode", "marionette\\source-a/model"),
        ("grok-build", "marionette/source-a/model"),
    ] {
        assert_eq!(
            space.initial_model(agent).unwrap().as_deref(),
            Some(expected)
        );
    }
    for agent in ["claude-code", "codex", "antigravity"] {
        assert!(space.initial_model(agent).unwrap().is_none());
    }
    assert!(space.initial_model("other").is_err());
    space.bridge.as_mut().unwrap().entry_id = "other-account".into();
    assert!(space.initial_model("codex").is_err());
    assert!(space.initial_model("claude-code").unwrap().is_none());
}
