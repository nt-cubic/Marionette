    use super::*;
    use std::sync::mpsc::Receiver;

    #[test]
    fn grok_trust_is_opt_in_on_all_default_launch_paths() {
        let config = crate::models::AgentConfig::defaults().into_iter()
            .find(|agent| agent.id == "grok-build").unwrap();
        let meta = crate::agent_registry::harness_meta("grok-build");
        assert_eq!(config.args, vec!["agent", "stdio"]);
        assert_eq!(meta.args, &["agent", "stdio"]);
        let (command, args) = crate::process_util::prefer_fast_acp_launch(&config.command, &config.args);
        assert!(grok_trust_notice(&command, &args).is_some());
        let explicit = vec!["--trust".to_string(), "agent".to_string(), "stdio".to_string()];
        let (command, args) = crate::process_util::prefer_fast_acp_launch("grok", &explicit);
        assert_eq!(args, explicit);
        assert!(grok_trust_notice(&command, &args).is_none());
        assert!(grok_trust_notice("codex", &[]).is_none());
    }

    #[test]
    fn removal_reserves_only_idle_launches_and_invalidates_waiters_on_success() {
        let acp = AcpService::new();
        let ids = vec!["session-a".into(), "worker-a".into()];
        let worker = acp.launch_gate("worker-a");
        let held = worker.lock().unwrap();
        assert_eq!(acp.with_idle_launches(&ids, || Ok(())).unwrap_err(), "project_session_busy");
        drop(held);
        assert!(acp.with_idle_launches::<()>(&ids, || Err("offline".into())).is_err());
        assert!(Arc::ptr_eq(&worker, &acp.launch_gate("worker-a")));
        acp.with_idle_launches(&ids, || {
            assert!(acp.launch_gate("session-a").try_lock().is_err());
            assert!(acp.launch_gate("other").try_lock().is_ok());
            Ok(())
        }).unwrap();
        assert!(!Arc::ptr_eq(&worker, &acp.launch_gate("worker-a")));
    }

    #[test]
    fn concurrent_attaches_share_only_their_own_session_start() {
        let acp = AcpService::new();
        let first = acp.launch_gate("staff");
        let held = first.lock().unwrap();
        let other = acp.clone();
        let waiter = std::thread::spawn(move || {
            let attach = other.launch_gate("staff");
            assert!(attach.try_lock().is_err());
            assert!(other.launch_gate("worker").try_lock().is_ok());
            attach
        })
        .join()
        .unwrap();
        drop(held);
        drop(first);
        assert!(Arc::ptr_eq(&waiter, &acp.launch_gate("staff")));
        drop(waiter);
        let _active = acp.launch_gate("next");
        assert_eq!(acp.launches.lock().unwrap().len(), 1);
    }

    #[test]
    fn process_exit_intentional_stop_only_announces_reader_completion() {
        let exit = ProcessExit::default();
        exit.stop();
        assert!(exit.intentional());
        assert!(!exit.claim(true), "child.kill() may close stdin first");
        assert!(exit.claim(false), "stdout reports one intentional stop");
        assert!(!exit.claim(false));
    }

    #[test]
    fn process_exit_broken_input_and_eof_notify_once_in_either_order() {
        for writer_first in [false, true] {
            let exit = ProcessExit::default();
            assert!(exit.claim(writer_first));
            assert!(!exit.claim(!writer_first));
            exit.stop();
            assert!(!exit.claim(false), "cleanup must not announce another exit");
        }
    }

    #[test]
    fn replay_ring_keeps_per_session_order_and_filters_target() {
        // Unique ids keep this test independent of other tests sharing the
        // process-global ring/seq maps. `emit_acp_event` stamps the seq then
        // files; the test reproduces those two steps directly.
        let sid = format!("session-replay-test-{}", std::process::id());
        for i in 1..=3u64 {
            let event = AcpEvent {
                session_id: sid.clone(),
                kind: "notification".into(),
                method: Some("session/update".into()),
                data: json!({ "i": i }),
                seq: bump_session_seq(&sid),
            };
            file_for_replay(&event);
        }
        let replayed = replay_events(&sid, 0, "main", 16).unwrap();
        let seqs: Vec<u64> = replayed.iter().map(|event| event.seq).collect();
        assert_eq!(seqs, vec![1, 2, 3], "replay must be oldest-first, gap-free");
        // since_seq is exclusive; limit is respected.
        let replayed = replay_events(&sid, 1, "main", 1).unwrap();
        assert_eq!(replayed.len(), 1);
        assert_eq!(replayed[0].seq, 2);
    }

    #[test]
    fn strip_ansi_drops_csi_and_keeps_text() {
        assert_eq!(
            strip_ansi("\u{1b}[91m\u{1b}[1mError: \u{1b}[0mConfiguration is invalid"),
            "Error: Configuration is invalid"
        );
        assert_eq!(strip_ansi("plain"), "plain");
    }

    #[test]
    fn stderr_tail_keeps_last_lines_without_ansi() {
        let tail = Arc::new(Mutex::new(Vec::new()));
        push_stderr_tail(
            &tail,
            "\u{1b}[91mError: \u{1b}[0mConfiguration is invalid at OPENCODE_CONFIG_CONTENT",
        );
        push_stderr_tail(
            &tail,
            "↳ Missing key provider.marionette.models.grok/grok-4.7@500k.limit.output",
        );
        push_stderr_tail(&tail, "   ");
        let text = stderr_tail_text(&tail);
        assert!(text.contains("Error: Configuration is invalid at OPENCODE_CONFIG_CONTENT"));
        assert!(text.contains("Missing key"));
        assert!(!text.contains('\u{1b}'));
    }

    #[test]
    fn dsh_package_found_from_unwrapped_npm_launcher() {
        let root =
            std::env::temp_dir().join(format!("marionette-dsh-lookup-{}", std::process::id()));
        let package = root.join("node_modules").join("@deepseek-ai").join("dsh");
        fs::create_dir_all(package.join("lib")).unwrap();
        fs::write(package.join("package.json"), "{}").unwrap();
        assert_eq!(
            dsh_package_from_resolved(&package.join("lib").join("bin.js")),
            Some(package.clone())
        );
        assert_eq!(dsh_package_from_resolved(&root.join("dsh.cmd")), None);
        fs::remove_dir_all(root).unwrap();
    }

    /// ZCode desktop installs hide in custom dirs; the install dir has to come
    /// out of the Start-Menu shortcut's UTF-16 LocalBasePath run, with or
    /// without the trailing executable name.
    #[test]
    fn lnk_utf16_dir_finds_the_install_dir() {
        let dir = std::env::temp_dir().join(format!("marionette-zcode-lnk-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let write_lnk = |name: &str, text: &str| {
            let mut bytes: Vec<u8> = Vec::new();
            for ch in text.chars() {
                bytes.extend_from_slice(&(ch as u16).to_le_bytes());
            }
            let lnk = dir.join(name);
            fs::write(&lnk, bytes).unwrap();
            lnk
        };
        // Full target path …\ZCode.exe → parent dir.
        let lnk = write_lnk(
            "with-exe.lnk",
            "\0\0D:\\Program Files\\ZCode\\ZCode.exe\0\0",
        );
        assert_eq!(
            lnk_candidate_dirs(&lnk).first().map(PathBuf::as_path),
            Some(Path::new("D:\\Program Files\\ZCode"))
        );
        // Bare install-dir run works as-is.
        let lnk = write_lnk("bare-dir.lnk", "\0\0D:\\Apps\\ZCode\0\0");
        assert_eq!(
            lnk_candidate_dirs(&lnk).first().map(PathBuf::as_path),
            Some(Path::new("D:\\Apps\\ZCode"))
        );
        // Runs without a drive colon (app ids like dev.zcode.app) are ignored.
        let lnk = write_lnk("noise.lnk", "\0\0dev.zcode.app\0\0");
        assert_eq!(lnk_candidate_dirs(&lnk), Vec::<PathBuf>::new());
        fs::remove_dir_all(&dir).ok();
    }

    /// Real ZCode.lnk (probed 2026-10-23) stores LocalBasePath as ANSI
    /// (`D:\Program Files\ZCode\ZCode.exe`) and a UTF-16 even-aligned scan
    /// hits a junk run first (`D:\Program Files\ZCode``). Returning that
    /// first match and then giving up on the whole shortcut is how we
    /// missed a present desktop install.
    #[test]
    fn lnk_ansi_localbasepath_survives_utf16_junk_prefix() {
        let root =
            std::env::temp_dir().join(format!("marionette-zcode-ansi-{}", std::process::id()));
        let install = root.join("ZCode");
        let glm = install.join("resources").join("glm");
        fs::create_dir_all(&glm).unwrap();
        let cjs = glm.join("zcode.cjs");
        fs::write(&cjs, b"// stub\n").unwrap();

        let mut bytes = Vec::new();
        for ch in "D:\\Program Files\\ZCode`".chars() {
            bytes.extend_from_slice(&(ch as u16).to_le_bytes());
        }
        bytes.extend_from_slice(&[0, 0]);
        let ansi = format!("{}\\ZCode.exe", install.display());
        bytes.extend_from_slice(ansi.as_bytes());
        bytes.push(0);

        let lnk = root.join("ZCode.lnk");
        fs::write(&lnk, &bytes).unwrap();

        let found = lnk_candidate_dirs(&lnk)
            .into_iter()
            .map(|dir| dir.join("resources").join("glm").join("zcode.cjs"))
            .find(|p| p.is_file());
        assert_eq!(found.as_deref(), Some(cjs.as_path()));
        fs::remove_dir_all(&root).ok();
    }

    /// If this machine has the desktop CLI where the 2026-10-23 session
    /// looked, `zcode_bin_path` must find it — the UTF-16-only parser did not.
    #[test]
    fn zcode_bin_path_finds_desktop_cjs_when_installed() {
        let known = PathBuf::from(r"D:\Program Files\ZCode\resources\glm\zcode.cjs");
        if !known.is_file() {
            return;
        }
        assert_eq!(zcode_bin_path().as_deref(), Some(known.as_path()));
    }

    /// Effort must survive an agent that advertises no effort config option —
    /// that is exactly Grok, whose only transport is session/set_model `_meta`.
    #[test]
    fn effort_expands_without_a_config_id() {
        let updates = expand_config_updates(&json!({ "effortId": "low" }), None).unwrap();
        assert_eq!(updates.len(), 1);
        assert_eq!(updates[0].target, ConfigTarget::Effort);
        assert_eq!(updates[0].config_id, None);
        assert_eq!(updates[0].value, json!("low"));
    }

    /// End to end on the real wire shape: what session/new advertises for a
    /// custom catalog entry has to reach the re-assert gate unchanged.
    #[test]
    fn a_custom_catalog_menu_survives_parsing_into_the_reassert_gate() {
        let response = json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "deepseek-flash",
                "availableModels": [{
                    "modelId": "deepseek-flash",
                    "name": "DeepSeek Flash (Official)",
                    "_meta": {
                        "reasoningEffort": "max",
                        "reasoningEfforts": [
                            { "id": "none", "label": "No Reasoning" },
                            { "id": "minimal", "label": "Minimal Effort" },
                            { "id": "low", "label": "Low Effort" },
                            { "id": "medium", "label": "Medium Effort" },
                            { "id": "high", "label": "High Effort" },
                            { "id": "xhigh", "label": "Extra High Effort" },
                            { "id": "max", "label": "Max Effort" }
                        ]
                    }
                }]
            }
        });
        let caps = parse_session_capabilities(&response);
        assert_eq!(caps.effort_options.len(), 7);
        assert_eq!(reassertable_effort(&caps).as_deref(), Some("max"));
        assert_eq!(
            caps.model_effort_menus
                .get("deepseek-flash")
                .map(|m| m.len()),
            Some(7)
        );
        assert_eq!(
            caps.model_default_efforts
                .get("deepseek-flash")
                .map(String::as_str),
            Some("max")
        );
    }

    fn caps_with_effort(current: Option<&str>, menu: &[&str]) -> CapabilitySnapshot {
        CapabilitySnapshot {
            modes: Vec::new(),
            models: Vec::new(),
            thinking_effort: None,
            effort_options: menu
                .iter()
                .map(|id| ModeDef {
                    id: id.to_string(),
                    label: id.to_string(),
                    description: None,
                })
                .collect(),
            supports_cancel: true,
            current_mode: None,
            current_model: None,
            current_effort: None,
            current_effort_id: current.map(str::to_string),
            model_config_id: None,
            mode_config_id: None,
            effort_config_id: None,
            speed_options: Vec::new(),
            current_speed: None,
            permission_options: Vec::new(),
            permission_config_id: None,
            current_permission: None,
            permission_label: None,
            prompt_image: true,
            agent_prompt_image: None,
            omitted_mcp_servers: Vec::new(),
            model_images: HashMap::new(),
            model_context_sizes: HashMap::new(),
            model_effort_menus: HashMap::new(),
            model_default_efforts: HashMap::new(),
            effort_reject_models: Vec::new(),
            effort_in_model_id: false,
        }
    }

    /// A model switch re-asserts the session's level, and a custom Grok catalog
    /// entry goes past the old trio — dropping `max` there silently resets a
    /// DeepSeek/teamo session to the model default.
    #[test]
    fn a_model_switch_reasserts_levels_past_the_old_trio() {
        let deepseek = caps_with_effort(
            Some("max"),
            &["none", "minimal", "low", "medium", "high", "xhigh", "max"],
        );
        assert_eq!(reassertable_effort(&deepseek).as_deref(), Some("max"));

        let grok47 = caps_with_effort(Some("xhigh"), &["xhigh", "high", "medium", "low"]);
        assert_eq!(reassertable_effort(&grok47).as_deref(), Some("xhigh"));

        let low = caps_with_effort(Some("low"), &["xhigh", "high", "medium", "low"]);
        assert_eq!(reassertable_effort(&low).as_deref(), Some("low"));
    }

    /// Never re-assert a level the session did not advertise: an older harness
    /// build publishes no menu at all, where only the historical trio was sent.
    #[test]
    fn a_model_switch_never_invents_a_level() {
        let no_menu = caps_with_effort(Some("high"), &[]);
        assert_eq!(reassertable_effort(&no_menu).as_deref(), Some("high"));
        let no_menu_max = caps_with_effort(Some("max"), &[]);
        assert_eq!(reassertable_effort(&no_menu_max), None);

        let outside_menu = caps_with_effort(Some("max"), &["high", "medium", "low"]);
        assert_eq!(reassertable_effort(&outside_menu), None);

        let unknown = caps_with_effort(None, &["high", "medium", "low"]);
        assert_eq!(reassertable_effort(&unknown), None);
    }

    fn grok_mixed_catalog() -> Value {
        json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "deepseek-flash",
                "availableModels": [
                    {
                        "modelId": "deepseek-flash",
                        "name": "DeepSeek Flash (Official)",
                        "_meta": {
                            "reasoningEffort": "max",
                            "reasoningEfforts": [
                                { "id": "none", "label": "No Reasoning" },
                                { "id": "minimal", "label": "Minimal" },
                                { "id": "low", "label": "Low" },
                                { "id": "medium", "label": "Medium" },
                                { "id": "high", "label": "High" },
                                { "id": "xhigh", "label": "Extra High" },
                                { "id": "max", "label": "Max", "default": true }
                            ]
                        }
                    },
                    {
                        "modelId": "grok-4.6",
                        "name": "Grok 4.6",
                        "_meta": {
                            "reasoningEffort": "high",
                            "reasoningEfforts": [
                                { "id": "xhigh", "label": "Extra High" },
                                { "id": "high", "label": "High", "default": true },
                                { "id": "medium", "label": "Medium" },
                                { "id": "low", "label": "Low" }
                            ]
                        }
                    }
                ]
            }
        })
    }

    /// A Grok catalog mixes DeepSeek `max` with grok-4.6's four-level menu.
    /// Switching onto grok-4.6 must drop `max` (xAI 400) and take that model's
    /// default; a shared level like `high` must survive.
    #[test]
    fn a_model_switch_clamps_effort_to_the_target_menu() {
        let caps = parse_session_capabilities(&grok_mixed_catalog());
        assert_eq!(caps.current_effort_id.as_deref(), Some("max"));
        assert_eq!(caps.effort_options.len(), 7);
        assert_eq!(
            caps.model_default_efforts
                .get("grok-4.6")
                .map(String::as_str),
            Some("high")
        );

        assert_eq!(
            effort_for_model(&caps, "grok-4.6", &BridgeEffortGate::NotBridge).as_deref(),
            Some("high")
        );
        assert_eq!(
            effort_for_model(&caps, "deepseek-flash", &BridgeEffortGate::NotBridge).as_deref(),
            Some("max")
        );
        assert_eq!(clamp_effort_id(&caps, "grok-4.6", "max"), "high");
        assert_eq!(clamp_effort_id(&caps, "grok-4.6", "low"), "low");
        assert_eq!(clamp_effort_id(&caps, "deepseek-flash", "max"), "max");

        let mut on_high = caps.clone();
        on_high.current_effort_id = Some("high".to_string());
        assert_eq!(
            effort_for_model(&on_high, "grok-4.6", &BridgeEffortGate::NotBridge).as_deref(),
            Some("high")
        );
    }

    /// Bridged models (marionette prefix) split three ways on
    /// [`BridgeEffortGate`] (2026-11-13):
    /// - grok bridge without a written menu — 5f796506 stands: no effort
    ///   (grok answers any value with -32602 "unknown reasoning_effort
    ///   value", 2026-11-12 dev.log);
    /// - grok bridge with the menu we write into the owned table — pick from
    ///   that menu (current level when it fits, else its default);
    /// - non-grok bridges (dsh/zcode/opencode) — session-level knobs, the
    ///   advertised catalog/reassert path as before 5f796506.
    /// Menu-less non-bridged ids keep the transparent pass-through.
    #[test]
    fn bridged_effort_gates_by_menu() {
        let caps = parse_session_capabilities(&grok_mixed_catalog());
        assert!(is_bridge_native_model_id("marionette/grok/grok-4.6"));
        assert!(is_bridge_native_model_id("marionette::provider/model"));
        assert!(is_bridge_native_model_id("marionette\\engine\\model"));
        assert!(!is_bridge_native_model_id("grok-4.6"));
        assert!(!is_bridge_native_model_id("deepseek-flash"));

        // grok bridge, no written menu → None (5f796506 behavior).
        assert_eq!(
            effort_for_model(&caps, "marionette/grok/grok-4.6", &BridgeEffortGate::NoMenu),
            None
        );

        // grok bridge with the written menu: current "max" rides (it is in the
        // menu), an off-menu current falls to the menu's default "high".
        let menu = BridgeEffortGate::Menu(vec![
            "low".into(),
            "medium".into(),
            "high".into(),
            "max".into(),
        ]);
        assert_eq!(
            effort_for_model(&caps, "marionette/grok/grok-4.6", &menu).as_deref(),
            Some("max")
        );
        let mut off_menu = caps.clone();
        off_menu.current_effort_id = Some("xhigh".to_string());
        assert_eq!(
            effort_for_model(&off_menu, "marionette/grok/grok-4.6", &menu).as_deref(),
            Some("high")
        );
        // Menu gate snaps off-menu values onto the default.
        assert_eq!(menu.clamp("warp9"), "high");
        assert_eq!(menu.clamp("low"), "low");

        // Non-grok bridges: session-level knob path (reassertable "max").
        assert_eq!(
            effort_for_model(
                &caps,
                "marionette::provider/model",
                &BridgeEffortGate::NotBridge
            )
            .as_deref(),
            Some("max")
        );
        assert_eq!(
            effort_for_model(
                &caps,
                "marionette\\engine\\model",
                &BridgeEffortGate::NotBridge
            )
            .as_deref(),
            Some("max")
        );
        // 2026-10-30 批次的透传设计不动：无前缀的无菜单模型带当前档位。
        assert_eq!(
            effort_for_model(&caps, "deepseek-flash", &BridgeEffortGate::NotBridge).as_deref(),
            Some("max")
        );
    }

    /// A set_config_option echo has no `models` field. The per-model menus
    /// from session/new have to survive, or the clamp after a model switch
    /// has nothing to read.
    #[test]
    fn a_switch_can_remove_the_effort_control_but_a_partial_echo_cannot() {
        let mut prev = parse_session_capabilities(&json!({ "sessionId": "s" }));
        prev.current_model = Some("large".into());
        prev.model_config_id = Some("model".into());
        prev.effort_config_id = Some("reasoning_effort".into());
        prev.current_effort_id = Some("deep".into());
        prev.effort_options.push(ModeDef {
            id: "deep".into(), label: "Deep".into(), description: None,
        });
        let mut echo = parse_session_capabilities(&json!({ "sessionId":"s" }));
        carry_forward_unsaid(&mut echo, &prev);
        assert_eq!(echo.current_model.as_deref(), Some("large"));
        assert_eq!(echo.effort_options.len(), 1);
        let mut next = parse_session_capabilities(&json!({ "sessionId":"s" }));
        next.current_model = Some("fast".into());
        carry_forward_unsaid(&mut next, &echo);
        assert!(next.effort_options.is_empty());
        assert!(next.current_effort_id.is_none());
        assert!(next.effort_config_id.is_none());
    }

    #[test]
    fn a_config_echo_keeps_per_model_effort_menus() {
        let prev = parse_session_capabilities(&grok_mixed_catalog());
        let mut echo = parse_session_capabilities(&json!({
            "sessionId": "s1",
            "configOptions": [{
                "id": "model", "name": "Model", "category": "model", "type": "select",
                "currentValue": "grok-4.6",
                "options": [
                    { "value": "deepseek-flash", "name": "DeepSeek Flash" },
                    { "value": "grok-4.6", "name": "Grok 4.6" }
                ]
            }]
        }));
        assert!(echo.model_effort_menus.is_empty());
        carry_forward_unsaid(&mut echo, &prev);
        assert_eq!(
            echo.model_effort_menus.get("grok-4.6").map(|m| m.len()),
            Some(4)
        );
        assert_eq!(echo.current_effort_id.as_deref(), Some("max"));
        assert_eq!(
            effort_for_model(&echo, "grok-4.6", &BridgeEffortGate::NotBridge).as_deref(),
            Some("high")
        );
    }

    /// The effort-reject latch is learned from a failed write, never from a
    /// response, so a config echo must not drop it — otherwise every model
    /// switch would re-arm the doomed writes grok ≥1.0.5x rejects for GLM
    /// entries (`-32602 "does not support reasoning effort"`).
    #[test]
    fn a_config_echo_keeps_the_effort_reject_latch() {
        let mut prev = parse_session_capabilities(&grok_mixed_catalog());
        prev.effort_reject_models.push("zai-glm-5.3".to_string());
        let mut echo = parse_session_capabilities(&json!({
            "sessionId": "s1",
            "configOptions": [{
                "id": "model", "name": "Model", "category": "model", "type": "select",
                "currentValue": "zai-glm-5.3",
                "options": [
                    { "value": "deepseek-flash", "name": "DeepSeek Flash" },
                    { "value": "zai-glm-5.3", "name": "GLM 5.3" }
                ]
            }]
        }));
        assert!(echo.effort_reject_models.is_empty());
        carry_forward_unsaid(&mut echo, &prev);
        assert!(effort_write_rejected(&echo, Some("zai-glm-5.3")));
        assert!(!effort_write_rejected(&echo, Some("deepseek-flash")));
    }

    /// grok words a per-model rejection and a bad value differently; only the
    /// former may latch the knob off.
    #[test]
    fn effort_reject_matches_groks_gate_error_only() {
        let gate = r#"{"code":-32602,"message":"Invalid params","data":"the session's current model does not support reasoning effort"}"#;
        assert!(is_invalid_params(gate));
        assert!(is_effort_reject_error(gate));

        let unknown =
            r#"{"code":-32602,"message":"Invalid params","data":"unknown reasoning_effort value"}"#;
        assert!(is_invalid_params(unknown));
        assert!(!is_effort_reject_error(unknown));
    }

    /// Without a per-model catalog the new helpers equal the old session-wide
    /// gate, so DeepSeek Harness / Claude keep their existing behaviour.
    #[test]
    fn effort_for_model_falls_back_without_a_catalog() {
        let deepseek = caps_with_effort(
            Some("max"),
            &["none", "minimal", "low", "medium", "high", "xhigh", "max"],
        );
        assert_eq!(
            effort_for_model(&deepseek, "whatever", &BridgeEffortGate::NotBridge).as_deref(),
            reassertable_effort(&deepseek).as_deref()
        );
        assert_eq!(clamp_effort_id(&deepseek, "whatever", "max"), "max");
        assert_eq!(clamp_effort_id(&deepseek, "whatever", "nope"), "nope");
    }

    #[test]
    fn grok_execute_mode_tries_default_before_legacy_build() {
        assert_eq!(
            grok_mode_ids_to_try("build"),
            vec!["default".to_string(), "build".to_string()]
        );
        assert_eq!(
            grok_mode_ids_to_try("default"),
            vec!["default".to_string(), "build".to_string()]
        );
        assert_eq!(grok_mode_ids_to_try("plan"), vec!["plan".to_string()]);
        assert!(is_unknown_mode_id(
            r#"{"code":-32602,"message":"Invalid params","data":"unknown mode id: build"}"#
        ));
        assert!(!is_unknown_mode_id(
            r#"{"code":-32602,"message":"Invalid params","data":"unknown config option: mode"}"#
        ));
    }

    /// A mode change must stay recognisable as a *mode* after expansion, or the
    /// -32601 retry has no way to pick session/set_mode.
    #[test]
    fn mode_keeps_its_target_through_expansion() {
        let updates = expand_config_updates(&json!({ "mode": "plan" }), None).unwrap();
        assert_eq!(updates[0].target, ConfigTarget::Mode);
        assert_eq!(updates[0].config_id.as_deref(), Some("mode"));

        // Passthrough form must classify too (Composer sends this shape).
        let passthrough =
            expand_config_updates(&json!({ "configId": "mode", "value": "build" }), None).unwrap();
        assert_eq!(passthrough[0].target, ConfigTarget::Mode);
    }

    #[test]
    fn method_not_found_is_distinguished_from_a_rejected_value() {
        assert!(is_method_not_found(
            r#"{"code":-32601,"message":"Method not found"}"#
        ));
        // A rejected *value* must not trigger the legacy retry.
        assert!(!is_method_not_found(
            r#"{"code":-32602,"message":"Unknown config option: effort"}"#
        ));
    }

    /// Grok ≥ 1.0 answers -32602 for a config id it never advertised, and only
    /// that case may fall back to the per-knob RPC.
    #[test]
    fn only_unadvertised_config_ids_fall_back_on_invalid_params() {
        assert!(is_invalid_params(
            r#"{"code":-32602,"message":"Invalid params"}"#
        ));
        assert!(!is_invalid_params(
            r#"{"code":-32601,"message":"Method not found"}"#
        ));

        // Grok advertises `model` but no `mode`/`effort` option.
        let mut caps = parse_session_capabilities(&json!({ "sessionId": "s1" }));
        caps.model_config_id = Some("model".to_string());
        assert!(config_id_is_advertised(
            Some(&caps),
            ConfigTarget::Model,
            "model"
        ));
        assert!(!config_id_is_advertised(
            Some(&caps),
            ConfigTarget::Mode,
            "mode"
        ));
        assert!(!config_id_is_advertised(
            Some(&caps),
            ConfigTarget::Effort,
            "effort"
        ));
        // Claude's advertised effort id must never take the legacy path.
        caps.effort_config_id = Some("effort".to_string());
        assert!(config_id_is_advertised(
            Some(&caps),
            ConfigTarget::Effort,
            "effort"
        ));
        // No snapshot at all: nothing is advertised, so nothing is trusted.
        assert!(!config_id_is_advertised(None, ConfigTarget::Model, "model"));
    }

    /// Grok reports its ceiling only here, so this is the whole reason the
    /// Usage panel can show `used / size` for it at all.
    #[test]
    fn context_size_comes_from_the_current_model_entry() {
        let response = json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "grok-4.5",
                "availableModels": [
                    { "modelId": "other", "_meta": { "totalContextTokens": 111 } },
                    { "modelId": "grok-4.5", "_meta": { "totalContextTokens": 500000 } }
                ]
            }
        });
        assert_eq!(advertised_context_size(&response), Some(500000));

        // Agents that never advertise a ceiling must yield None, not a guess.
        assert_eq!(advertised_context_size(&json!({ "sessionId": "s1" })), None);
    }

    /// The ceiling map covers the whole catalog, so a later model switch can
    /// move the Usage meter off whatever model was current at session/new.
    #[test]
    fn model_context_sizes_cover_the_whole_catalog() {
        let response = json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "qwen-small",
                "availableModels": [
                    { "modelId": "qwen-small", "_meta": { "totalContextTokens": 262144 } },
                    { "modelId": "grok-4.6", "_meta": { "totalContextTokens": 500000 } },
                    { "modelId": "big", "contextWindow": 1048576 },
                    { "modelId": "no-ceiling", "_meta": { "agentType": "x" } }
                ]
            }
        });
        let caps = parse_session_capabilities(&response);
        assert_eq!(caps.model_context_sizes.get("qwen-small"), Some(&262144));
        assert_eq!(caps.model_context_sizes.get("grok-4.6"), Some(&500000));
        assert_eq!(caps.model_context_sizes.get("big"), Some(&1048576));
        assert!(!caps.model_context_sizes.contains_key("no-ceiling"));

        // No catalog (Claude/Codex/OpenCode) → empty map, never a guess.
        assert!(parse_session_capabilities(&json!({ "sessionId": "s1" }))
            .model_context_sizes
            .is_empty());
    }

    /// Grok puts model + effort on `models.*`, not configOptions — typed ACP
    /// parse alone must not leave current_model empty.
    #[test]
    fn grok_models_field_fills_current_model_and_effort() {
        let response = json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "grok-4.5",
                "availableModels": [{
                    "modelId": "grok-4.5",
                    "name": "Grok 4.5",
                    "_meta": {
                        "reasoningEffort": "high",
                        "reasoningEfforts": [
                            { "id": "high", "label": "High Effort" },
                            { "id": "medium", "label": "Medium Effort" },
                            { "id": "low", "label": "Low Effort" }
                        ]
                    }
                }]
            }
        });
        let caps = parse_session_capabilities(&response);
        assert_eq!(caps.current_model.as_deref(), Some("grok-4.5"));
        assert_eq!(caps.current_effort_id.as_deref(), Some("high"));
        assert_eq!(caps.models.len(), 1);
        assert_eq!(caps.effort_options.len(), 3);
        assert!(caps.effort_options.iter().any(|o| o.id == "low"));
        assert!(!caps.effort_in_model_id);
        assert_eq!(wire_model_id(&caps, "grok-4.5", Some("low")), "grok-4.5");
    }

    /// `@openma/deepseek-harness-acp` 0.4.x session/new: sandbox levels live in
    /// both `modes` and configOption `mode` (Permissions); agent presets live
    /// under configOption `agent` (Standard / PTC / Minimal / Creator).
    fn openma_dsh_session_new() -> Value {
        json!({
            "sessionId": "s-dsh",
            "modes": {
                "currentModeId": "workspace-write",
                "availableModes": [
                    { "id": "read-only", "name": "Read-only",
                      "description": "Bash and file mutations are denied by the sandbox" },
                    { "id": "workspace-write", "name": "Workspace write",
                      "description": "Writes are confined to the session workspace" },
                    { "id": "danger-full-access", "name": "Full access",
                      "description": "No sandbox confinement" }
                ]
            },
            "configOptions": [
                {
                    "type": "select", "id": "mode", "name": "Permissions",
                    "category": "mode", "currentValue": "workspace-write",
                    "options": [
                        { "value": "read-only", "name": "Read-only" },
                        { "value": "workspace-write", "name": "Workspace write" },
                        { "value": "danger-full-access", "name": "Full access" }
                    ]
                },
                {
                    "type": "select", "id": "collaboration_mode",
                    "name": "Collaboration mode", "currentValue": "default",
                    "options": [
                        { "value": "default", "name": "Default" },
                        { "value": "plan", "name": "Plan" }
                    ]
                },
                {
                    "type": "select", "id": "model", "name": "Model",
                    "category": "model",
                    "currentValue": "deepseek-official::deepseek-flash",
                    "options": [
                        { "value": "deepseek-official::deepseek-flash",
                          "name": "DeepSeek-V41-Flash (DeepSeek)" },
                        { "value": "deepseek-official::deepseek-v4-pro",
                          "name": "DeepSeek-V4-Pro (DeepSeek)" }
                    ]
                },
                {
                    "type": "select", "id": "effort", "name": "Reasoning",
                    "category": "thought_level", "currentValue": "high",
                    "options": [
                        { "value": "off", "name": "Off" },
                        { "value": "low", "name": "Low" },
                        { "value": "high", "name": "High" },
                        { "value": "max", "name": "Max" }
                    ]
                },
                {
                    "type": "select", "id": "agent", "name": "Agent",
                    "currentValue": "standard",
                    "options": [
                        { "value": "standard", "name": "Standard",
                          "description": "Agent preset \"standard\"" },
                        { "value": "ptc", "name": "ptc",
                          "description": "Agent preset \"ptc\"" },
                        { "value": "minimal", "name": "Minimal",
                          "description": "Agent preset \"minimal\"" },
                        { "value": "cordis", "name": "Creator",
                          "description": "Agent preset \"cordis\"" }
                    ]
                }
            ]
        })
    }

    #[test]
    fn sparse_echo_keeps_the_other_controls_and_respects_explicit_model_withdrawal() {
        let fixture = openma_dsh_session_new();
        let mut caps = parse_session_capabilities(&fixture);
        caps.speed_options.push(SpeedOption {
            id: "fast".into(), config_id: "fast-mode".into(),
            label: "Fast".into(), description: None,
        });
        caps.current_speed = Some("fast".into());
        let mut effort = fixture["configOptions"][3].clone();
        effort["currentValue"] = json!("low");
        let echo = json!({ "sessionId":"s-dsh", "configOptions":[effort] });
        let next = refreshed_capabilities(&echo, Some(&caps));
        assert_eq!(next.current_effort_id.as_deref(), Some("low"));
        assert_eq!(next.current_model, caps.current_model);
        assert_eq!(next.models.len(), 2);
        assert_eq!(next.permission_options.len(), 3);
        assert_eq!(next.current_permission, caps.current_permission);
        assert_eq!(next.mode_config_id.as_deref(), Some("agent"));
        assert_eq!(next.current_mode.as_deref(), Some("standard"));
        assert_eq!(next.current_speed.as_deref(), Some("fast"));
        assert_eq!(next.speed_options.len(), 1);

        let value_only = refreshed_capabilities(&json!({
            "configOptions":[{"id":"model","currentValue":"deepseek-official::deepseek-v4-pro"}],
        }), Some(&next));
        assert_eq!(value_only.models.len(), 2);
        assert_eq!(value_only.current_model.as_deref(), Some("deepseek-official::deepseek-v4-pro"));
        let mut model = fixture["configOptions"][2].clone();
        model["options"].as_array_mut().unwrap().truncate(1);
        let smaller = refreshed_capabilities(&json!({"configOptions":[model]}), Some(&next));
        assert_eq!(smaller.models.len(), 1);
        assert_eq!(smaller.current_permission, caps.current_permission);
        let silent = refreshed_capabilities(&json!({"configOptions":[]}), Some(&smaller));
        assert_eq!(silent.models.len(), 1);
        model["options"] = json!([]);
        model["currentValue"] = json!("");
        let empty = refreshed_capabilities(&json!({"configOptions":[model]}), Some(&silent));
        assert!(empty.models.is_empty());
        assert!(empty.current_model.is_none());
        assert_eq!(empty.mode_config_id.as_deref(), Some("agent"));
        let legacy = refreshed_capabilities(
            &json!({"configOptions":[], "models":{"availableModels":[]}}), Some(&next),
        );
        assert!(legacy.models.is_empty());
    }

    #[test]
    fn openma_separates_mode_and_permission_through_wire_and_local_updates() {
        let mut caps = parse_session_capabilities(&openma_dsh_session_new());
        for (key, value, target, mode, permission) in [
            ("mode", "read-only", ConfigTarget::Permission, "standard", "read-only"),
            ("agent", "minimal", ConfigTarget::Mode, "minimal", "read-only"),
        ] {
            let updates = expand_config_updates(
                &json!({ "configId":key, "value":value }), Some(&caps),
            ).unwrap();
            assert_eq!(updates[0].target, target);
            apply_local_config_change(&mut caps, updates[0].target, key, &updates[0].value);
            assert_eq!(caps.current_mode.as_deref(), Some(mode));
            assert_eq!(caps.current_permission.as_deref(), Some(permission));
        }
        let partial = refreshed_capabilities(&json!({
            "configOptions":[{"id":"mode", "currentValue":"workspace-write"}]
        }), Some(&caps));
        assert_eq!(partial.current_permission.as_deref(), Some("workspace-write"));
        assert_eq!(partial.current_mode.as_deref(), Some("minimal"));
        assert_eq!(partial.mode_config_id.as_deref(), Some("agent"));
        for patch in [
            json!({"permission":"unknown"}),
            json!({"configId":"mode","value":"minimal"}),
            json!({"configId":"mode","value":true}),
            json!({"configId":"sandbox","value":"danger-full-access"}),
        ] {
            assert!(expand_config_updates(&patch, Some(&caps)).is_err());
        }
        caps.mode_config_id = None;
        let legacy = expand_config_updates(&json!({"mode":"standard"}), Some(&caps)).unwrap();
        assert_eq!(legacy[0].config_id, None);
        assert_eq!(legacy[0].target, ConfigTarget::Mode);
        assert_eq!(caps.current_permission.as_deref(), Some("read-only"));
    }

    #[test]
    fn openma_dsh_agent_presets_are_the_mode_chip() {
        let caps = parse_session_capabilities(&openma_dsh_session_new());
        assert_eq!(
            caps.modes.iter().map(|m| m.id.clone()).collect::<Vec<_>>(),
            vec!["standard", "ptc", "minimal", "cordis"]
        );
        assert_eq!(
            caps.modes
                .iter()
                .map(|m| m.label.clone())
                .collect::<Vec<_>>(),
            vec!["Standard", "PTC", "Minimal", "Creator"]
        );
        assert_eq!(caps.current_mode.as_deref(), Some("standard"));
        assert_eq!(caps.mode_config_id.as_deref(), Some("agent"));

        assert_eq!(caps.permission_config_id.as_deref(), Some("mode"));
        assert_eq!(caps.permission_label.as_deref(), Some("Permissions"));
        assert_eq!(
            caps.permission_options
                .iter()
                .map(|m| m.id.clone())
                .collect::<Vec<_>>(),
            vec!["read-only", "workspace-write", "danger-full-access"]
        );
        assert_eq!(caps.current_permission.as_deref(), Some("workspace-write"));

        assert_eq!(caps.model_config_id.as_deref(), Some("model"));
        assert_eq!(caps.models.len(), 2);
        assert_eq!(caps.effort_config_id.as_deref(), Some("effort"));
        assert_eq!(
            caps.effort_options
                .iter()
                .map(|o| o.id.clone())
                .collect::<Vec<_>>(),
            vec!["off", "low", "high", "max"]
        );

        let updates = expand_config_updates(&json!({ "mode": "minimal" }), Some(&caps)).unwrap();
        assert_eq!(updates[0].config_id.as_deref(), Some("agent"));
        assert_eq!(updates[0].value, json!("minimal"));
    }

    /// The three `configOptions` DeepSeek Harness returns, with `current` on the
    /// model select. `reasoning` is the effort knob (as 推理档位) and `sandbox`
    /// (文件权限) is not a Composer knob at all.
    fn deepseek_config_options(current: &str) -> Value {
        json!([
            {
                "type": "select",
                "id": "model",
                "name": "模型",
                "category": "model",
                "currentValue": current,
                "options": [
                    { "group": "deepseek-official", "name": "DeepSeek", "options": [
                        { "value": "deepseek-official::deepseek-flash", "name": "DeepSeek-V4.1-Flash" },
                        { "value": "deepseek-official::deepseek-v4-pro", "name": "DeepSeek-V4-Pro" }
                    ] },
                    { "group": "xai", "name": "xai", "options": [
                        { "value": "xai::grok-4.6", "name": "Grok 4.6" }
                    ] }
                ]
            },
            {
                "type": "select",
                "id": "reasoning",
                "name": "推理档位",
                "category": "model",
                "currentValue": "high",
                "options": [
                    { "value": "off", "name": "关闭" },
                    { "value": "low", "name": "低" },
                    { "value": "high", "name": "高" },
                    { "value": "max", "name": "最高" }
                ]
            },
            {
                "type": "select",
                "id": "sandbox",
                "name": "文件权限",
                "category": "mode",
                "currentValue": "workspace-write",
                "options": [
                    { "value": "read-only", "name": "只读" },
                    { "value": "workspace-write", "name": "可写工作区" },
                    { "value": "danger-full-access", "name": "完全访问" }
                ]
            }
        ])
    }

    /// `session/new` as deepseek-acp 0.9.0 answers it (grouped model catalog;
    /// the app's own run reports the same models with the provider prefix
    /// dropped when DeepSeek is the only reachable provider).
    fn deepseek_session_new() -> Value {
        json!({
            "sessionId": "s1",
            "configOptions": deepseek_config_options("deepseek-official::deepseek-flash"),
            "modes": {
                "availableModes": [
                    { "id": "default", "name": "常规" },
                    { "id": "plan", "name": "计划" }
                ],
                "currentModeId": "default"
            }
        })
    }

    /// DeepSeek Harness ships its 推理档位 select as `category: "model"` and its
    /// 文件权限 select as `category: "mode"` (probed 2026-09-25, deepseek-acp
    /// 0.9.0). Trusting the category handed the Composer 关闭/低/高/最高 as the
    /// model list and the sandbox levels as the modes, so no real model could be
    /// picked. The id decides now — and both parse paths have to agree.
    #[test]
    fn mislabelled_config_options_do_not_steal_a_knob() {
        let response = deepseek_session_new();

        let typed: acp_schema::NewSessionResponse =
            serde_json::from_value(response.clone()).expect("typed ACP parse");
        let legacy = legacy_modes_from_json(&response);
        let held = KnobClaims {
            mode: legacy.is_some(),
            ..KnobClaims::default()
        };
        for caps in [
            parse_capabilities_from_typed(typed, legacy.clone(), held),
            parse_capabilities_fallback(&response, legacy, held),
            parse_session_capabilities(&response),
        ] {
            assert_eq!(
                caps.models.iter().map(|m| m.id.clone()).collect::<Vec<_>>(),
                vec![
                    "deepseek-official::deepseek-flash",
                    "deepseek-official::deepseek-v4-pro",
                    "xai::grok-4.6"
                ]
            );
            assert_eq!(
                caps.current_model.as_deref(),
                Some("deepseek-official::deepseek-flash")
            );
            assert_eq!(caps.model_config_id.as_deref(), Some("model"));

            // The reasoning select is the effort knob, not a model catalog.
            assert_eq!(caps.effort_config_id.as_deref(), Some("reasoning"));
            assert_eq!(
                caps.effort_options
                    .iter()
                    .map(|o| o.id.clone())
                    .collect::<Vec<_>>(),
                vec!["off", "low", "high", "max"]
            );
            assert_eq!(caps.current_effort_id.as_deref(), Some("high"));

            // The pre-v2 `modes` field owns the mode knob; the sandbox select is
            // a knob of its own. Nothing names a mode config option, so mode
            // changes route through session/set_mode (the RPC that takes exactly
            // these ids).
            assert_eq!(
                caps.modes.iter().map(|m| m.id.clone()).collect::<Vec<_>>(),
                vec!["default", "plan"]
            );
            assert_eq!(caps.current_mode.as_deref(), Some("default"));
            assert_eq!(caps.mode_config_id, None);

            // 文件权限 takes the permission knob — not the mode one, despite its
            // `category: "mode"`. Its own label rides along so the chip is not
            // hard-coded to DSH's wording.
            assert_eq!(caps.permission_config_id.as_deref(), Some("sandbox"));
            assert_eq!(caps.permission_label.as_deref(), Some("文件权限"));
            assert_eq!(
                caps.permission_options
                    .iter()
                    .map(|o| o.id.clone())
                    .collect::<Vec<_>>(),
                vec!["read-only", "workspace-write", "danger-full-access"]
            );
            assert_eq!(caps.current_permission.as_deref(), Some("workspace-write"));
        }
    }

    /// Codex model rows are gated by the CLI version, and `codex-acp` ships its
    /// own pinned copy — so the ambient CLI is only worth handing over when it
    /// reaches the floor. An older one must stay ignored (its menu is shorter,
    /// never longer). See `CODEX_ACP_MIN_CLIENT`.
    #[test]
    fn codex_cli_floor_keeps_short_menus_off_the_adapter() {
        // The version this machine actually has: below the floor.
        assert!(!codex_cli_passes_floor("0.171.0"));
        // The adapter's own bundle: also below.
        assert!(!codex_cli_passes_floor("0.176.1"));
        // One patch short of gpt-6.3-astra (probed: the row is missing).
        assert!(!codex_cli_passes_floor("0.177.0"));
        // The floor itself and anything newer.
        assert!(codex_cli_passes_floor("0.177.1"));
        assert!(codex_cli_passes_floor("0.177.3"));
        assert!(codex_cli_passes_floor("1.0.0"));
        // Prereleases order by their numeric core: a newer core passes, an
        // older minor does not. A prerelease of the floor itself is treated as
        // older than the floor — `is_newer` ranks a stable release above the
        // prerelease of the same number, and only stable builds were probed.
        assert!(!codex_cli_passes_floor("0.177.1-beta.2"));
        assert!(codex_cli_passes_floor("0.177.2-alpha.1"));
        assert!(!codex_cli_passes_floor("0.176.9-alpha.4"));
        // No usable version → keep the bundle.
        assert!(!codex_cli_passes_floor(""));
        assert!(!codex_cli_passes_floor("garbage"));

        // Escape hatch: any of these spellings pins the adapter's own copy.
        assert!(force_bundled_codex(Some("bundle")));
        assert!(force_bundled_codex(Some(" BUNDLE ")));
        assert!(force_bundled_codex(Some("builtin")));
        assert!(force_bundled_codex(Some("off")));
        assert!(!force_bundled_codex(Some("ambient")));
        assert!(!force_bundled_codex(None));
    }

    /// The stale copy in the active npm prefix must not veto a newer one further
    /// down PATH (2026-12-12: `D:\npm-global` 0.171.0 outranked a 0.177.3 that
    /// was genuinely usable, and a first-match gate rejected the machine).
    #[test]
    fn newest_codex_candidate_skips_the_ranked_but_stale_copy() {
        let versions = |path: &str| -> Option<String> {
            match path {
                "stale" => Some("0.171.0".to_string()),
                "bundle-ish" => Some("0.176.1".to_string()),
                "good" => Some("0.177.3".to_string()),
                "better" => Some("0.178.0".to_string()),
                "unreadable" => None,
                _ => Some("garbage".to_string()),
            }
        };
        let all = [
            "stale",
            "bundle-ish",
            "unreadable",
            "good",
            "better",
            "garbage",
        ];
        let picked = newest_codex_candidate(&all.iter().map(|s| s.to_string()).collect::<Vec<_>>(), versions);
        assert_eq!(
            picked,
            Some(("better".to_string(), "0.178.0".to_string()))
        );

        // Only the stale ones present → nothing to hand over.
        let stale_only = ["stale", "bundle-ish"];
        assert_eq!(
            newest_codex_candidate(
                &stale_only.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
                versions
            ),
            None
        );

        // Ties keep the earlier (higher-ranked) candidate.
        let tie = ["good", "good"];
        assert_eq!(
            newest_codex_candidate(&tie.iter().map(|s| s.to_string()).collect::<Vec<_>>(), versions),
            Some(("good".to_string(), "0.177.3".to_string()))
        );
    }

    /// Codex advertises its own read-only/agent/full-access switch as `mode`,
    /// a `collaboration_mode` plan switch and a `model_config` fast-mode toggle
    /// (probed 2026-09-25, codex-acp 1.10.0). Only `mode` may fill the mode knob.
    #[test]
    fn model_config_and_collaboration_mode_stay_off_the_mode_knob() {
        let response = json!({
            "sessionId": "s1",
            "configOptions": [
                { "id": "mode", "name": "Mode", "category": "mode", "type": "select",
                  "currentValue": "agent",
                  "options": [
                      { "value": "read-only", "name": "Ask for approval" },
                      { "value": "agent", "name": "Approve for me" },
                      { "value": "agent-full-access", "name": "Full access" }
                  ] },
                { "id": "collaboration_mode", "name": "Collaboration mode",
                  "category": "collaboration_mode", "type": "select", "currentValue": "default",
                  "options": [
                      { "value": "default", "name": "Default" },
                      { "value": "plan", "name": "Plan" }
                  ] },
                { "id": "model", "name": "Model", "category": "model", "type": "select",
                  "currentValue": "gpt-5.6-terra",
                  "options": [ { "value": "gpt-5.6-terra", "name": "GPT-5.6-Terra" } ] },
                { "id": "reasoning_effort", "name": "Reasoning effort",
                  "category": "thought_level", "type": "select", "currentValue": "medium",
                  "options": [
                      { "value": "low", "name": "Low" },
                      { "value": "medium", "name": "Medium" }
                  ] },
                { "id": "fast-mode", "name": "Fast mode", "category": "model_config",
                  "type": "select", "currentValue": "off",
                  "options": [
                      { "value": "off", "name": "Off" },
                      { "value": "on", "name": "On" }
                  ] }
            ],
            "modes": {
                "availableModes": [
                    { "id": "read-only", "name": "Ask for approval" },
                    { "id": "agent", "name": "Approve for me" },
                    { "id": "agent-full-access", "name": "Full access" }
                ],
                "currentModeId": "agent"
            }
        });

        let caps = parse_session_capabilities(&response);
        assert_eq!(
            caps.modes.iter().map(|m| m.id.clone()).collect::<Vec<_>>(),
            vec!["read-only", "agent", "agent-full-access"]
        );
        assert_eq!(caps.mode_config_id.as_deref(), Some("mode"));
        assert_eq!(caps.current_mode.as_deref(), Some("agent"));
        assert_eq!(caps.model_config_id.as_deref(), Some("model"));
        assert_eq!(caps.models.len(), 1);
        assert_eq!(caps.effort_config_id.as_deref(), Some("reasoning_effort"));
        assert_eq!(
            caps.effort_options
                .iter()
                .map(|o| o.id.clone())
                .collect::<Vec<_>>(),
            vec!["low", "medium"]
        );
        assert!(!caps.effort_in_model_id);
        // Codex has no separate permission select — its `mode` *is* the
        // permission axis — so nothing may invent a second control for it.
        assert_eq!(caps.permission_config_id, None);
        assert!(caps.permission_options.is_empty());
    }

    /// Codex Fast / Ultrafast are boolean config options. They must parse into
    /// their own knob (never steal mode/effort), and the current tier must come
    /// from the boolean currentValue.
    #[test]
    fn speed_boolean_options_land_on_their_own_knob() {
        let response = json!({
            "sessionId": "s1",
            "configOptions": [
                { "id": "model", "name": "Model", "category": "model", "type": "select",
                  "currentValue": "gpt-6.3-astra",
                  "options": [ { "value": "gpt-6.3-astra", "name": "GPT-6.3 Astra" } ] },
                { "id": "reasoning_effort", "name": "Reasoning effort", "category": "thought_level",
                  "type": "select", "currentValue": "medium",
                  "options": [
                      { "value": "low", "name": "Low" },
                      { "value": "medium", "name": "Medium" },
                      { "value": "persistent", "name": "Persistent",
                        "description": "Keep working on long-running tasks" }
                  ] },
                { "id": "mode", "name": "Mode", "category": "mode", "type": "select",
                  "currentValue": "agent",
                  "options": [ { "value": "agent", "name": "Agent" } ] },
                { "id": "fast-mode", "name": "Fast mode", "description": "2x speed, increased usage",
                  "category": "speed", "type": "boolean", "currentValue": true }
            ]
        });
        let caps = parse_session_capabilities(&response);
        assert_eq!(
            caps.speed_options
                .iter()
                .map(|o| (o.id.as_str(), o.config_id.as_str(), o.label.as_str()))
                .collect::<Vec<_>>(),
            vec![("fast", "fast-mode", "Fast mode")]
        );
        assert_eq!(
            caps.speed_options[0].description.as_deref(),
            Some("2x speed, increased usage")
        );
        assert_eq!(caps.current_speed.as_deref(), Some("fast"));
        // The speed toggle did not steal another knob.
        assert_eq!(caps.effort_config_id.as_deref(), Some("reasoning_effort"));
        assert_eq!(caps.current_effort_id.as_deref(), Some("medium"));
        assert_eq!(caps.mode_config_id.as_deref(), Some("mode"));
        assert_eq!(caps.current_mode.as_deref(), Some("agent"));
        // Persistent is a normal effort level, carried as the agent wrote it.
        assert!(caps
            .effort_options
            .iter()
            .any(|o| o.id == "persistent"
                && o.description.as_deref() == Some("Keep working on long-running tasks")));
    }

    /// A client that does not advertise boolean config options gets the same
    /// tier as an on/off select. The tier still parses.
    #[test]
    fn speed_select_fallback_picks_the_on_description() {
        let response = json!({
            "sessionId": "s1",
            "configOptions": [{
                "id": "fast-mode", "name": "Fast mode", "category": "speed", "type": "select",
                "currentValue": "off",
                "options": [
                    { "value": "off", "name": "Off", "description": "Default speed, normal usage" },
                    { "value": "on", "name": "On", "description": "1.5x speed, increased usage" }
                ]
            }]
        });
        let caps = parse_session_capabilities(&response);
        assert_eq!(caps.speed_options.len(), 1);
        assert_eq!(caps.speed_options[0].id, "fast");
        assert_eq!(
            caps.speed_options[0].description.as_deref(),
            Some("1.5x speed, increased usage")
        );
        assert_eq!(caps.current_speed, None);
    }

    /// A speed patch only ever names tiers the agent advertised: a named tier
    /// maps to its own config id with `true`, and "standard" turns every
    /// advertised tier off. An unadvertised tier fails closed.
    #[test]
    fn speed_patch_uses_advertised_ids_and_fails_closed() {
        let response = json!({
            "sessionId": "s1",
            "configOptions": [
                { "id": "fast-mode", "name": "Fast mode", "category": "speed", "type": "boolean",
                  "currentValue": false },
                { "id": "ultrafast-mode", "name": "Ultrafast mode", "category": "speed",
                  "type": "boolean", "currentValue": false }
            ]
        });
        let caps = parse_session_capabilities(&response);

        let on = expand_config_updates(&json!({ "speed": "fast" }), Some(&caps)).unwrap();
        assert_eq!(on.len(), 1);
        assert_eq!(on[0].target, ConfigTarget::Speed);
        assert_eq!(on[0].config_id.as_deref(), Some("fast-mode"));
        assert_eq!(on[0].value, Value::Bool(true));

        let ultra = expand_config_updates(&json!({ "speed": "ultrafast" }), Some(&caps)).unwrap();
        assert_eq!(ultra[0].config_id.as_deref(), Some("ultrafast-mode"));

        let off = expand_config_updates(&json!({ "speed": null }), Some(&caps)).unwrap();
        assert_eq!(off.len(), 2);
        assert!(off.iter().all(|u| u.value == Value::Bool(false)));
        assert_eq!(
            off.iter()
                .map(|u| u.config_id.clone().unwrap())
                .collect::<Vec<_>>(),
            vec!["fast-mode", "ultrafast-mode"]
        );

        let err = expand_config_updates(&json!({ "speed": "warp" }), Some(&caps)).unwrap_err();
        assert!(err.contains("does not advertise"));
    }

    /// ACP v1 boolean options need the `type: "boolean"` discriminator; without
    /// it codex-acp answers -32602 ("expected string, received boolean").
    #[test]
    fn boolean_config_option_carries_its_type_discriminator() {
        let on = config_option_params("s1", "fast-mode", &Value::Bool(true));
        assert_eq!(on["type"], "boolean");
        assert_eq!(on["value"], true);
        assert_eq!(on["configId"], "fast-mode");
        let id = config_option_params("s1", "model", &json!("gpt-6.3-astra"));
        assert!(id.get("type").is_none());
        assert_eq!(id["value"], "gpt-6.3-astra");
    }

    /// Codex ACP 2.x with an empty catalog (gateway listed none of the ChatGPT
    /// models) still reports the live model as `gpt-5.6-luna[xhigh]` and omits
    /// `reasoning_effort`. Peel that into a base model + current effort so the
    /// Composer can show the chip; the menu itself comes from the supplement.
    #[test]
    fn codex_empty_catalog_peels_combined_current_model() {
        let response = json!({
            "sessionId": "s1",
            "models": {
                "availableModels": [],
                "currentModelId": "gpt-5.6-luna[xhigh]"
            },
            "configOptions": [{
                "id": "mode", "name": "Mode", "category": "mode", "type": "select",
                "currentValue": "agent",
                "options": [
                    { "value": "read-only", "name": "Read-only" },
                    { "value": "agent", "name": "Agent" }
                ]
            }]
        });
        let caps = parse_session_capabilities(&response);
        assert_eq!(caps.current_model.as_deref(), Some("gpt-5.6-luna"));
        assert_eq!(caps.current_effort_id.as_deref(), Some("xhigh"));
        assert_eq!(caps.effort_config_id, None);
        assert!(caps.effort_options.is_empty());
        assert!(caps.effort_in_model_id);
        assert_eq!(
            caps.models
                .iter()
                .map(|m| m.id.as_str())
                .collect::<Vec<_>>(),
            vec!["gpt-5.6-luna"]
        );
        assert_eq!(
            wire_model_id(&caps, "gpt-5.6-luna", Some("high")),
            "gpt-5.6-luna[high]"
        );
        assert_eq!(reassertable_effort(&caps).as_deref(), Some("xhigh"));
        assert_eq!(
            wire_model_id(&caps, "gpt-5.4", reassertable_effort(&caps).as_deref()),
            "gpt-5.4[xhigh]"
        );
        assert_eq!(
            wire_model_id(&caps, "codex/gpt-6.1-terra", Some("xhigh")),
            "codex/gpt-6.1-terra",
            "engine share ids must not grow a [effort] suffix"
        );
        assert_eq!(
            split_combined_model_id("gpt-5.6-luna[xhigh]"),
            ("gpt-5.6-luna".into(), Some("xhigh".into()))
        );
        assert_eq!(
            split_combined_model_id("grok-4.7"),
            ("grok-4.7".into(), None)
        );
    }

    /// Pre-v2 `models.availableModels` lists each `model[effort]` as its own
    /// row. Dedup to unique bases and recover the effort menu from the suffixes.
    #[test]
    fn codex_legacy_catalog_dedupes_combined_ids_into_effort_menu() {
        let response = json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "gpt-5.6-luna[high]",
                "availableModels": [
                    { "modelId": "gpt-5.6-luna[low]", "name": "GPT-5.6 Luna (low)" },
                    { "modelId": "gpt-5.6-luna[high]", "name": "GPT-5.6 Luna (high)" },
                    { "modelId": "gpt-5.6-luna[xhigh]", "name": "GPT-5.6 Luna (xhigh)" },
                    { "modelId": "gpt-5.4[high]", "name": "GPT-5.4 (high)" }
                ]
            }
        });
        let caps = parse_session_capabilities(&response);
        assert_eq!(caps.current_model.as_deref(), Some("gpt-5.6-luna"));
        assert_eq!(caps.current_effort_id.as_deref(), Some("high"));
        assert_eq!(
            caps.models
                .iter()
                .map(|m| m.id.as_str())
                .collect::<Vec<_>>(),
            vec!["gpt-5.6-luna", "gpt-5.4"]
        );
        assert_eq!(
            caps.effort_options
                .iter()
                .map(|o| o.id.as_str())
                .collect::<Vec<_>>(),
            vec!["low", "high", "xhigh"]
        );
        assert_eq!(
            caps.models
                .iter()
                .map(|m| m.label.as_str())
                .collect::<Vec<_>>(),
            vec!["GPT-5.6 Luna", "GPT-5.4"]
        );
        assert!(caps.effort_in_model_id);
    }

    #[test]
    fn apply_local_model_write_peels_combined_id() {
        let mut caps = parse_session_capabilities(&json!({
            "sessionId": "s1",
            "models": {
                "availableModels": [],
                "currentModelId": "gpt-5.6-luna[xhigh]"
            }
        }));
        apply_local_config_change(&mut caps, ConfigTarget::Model, "model", &json!("gpt-5.4[low]"));
        assert_eq!(caps.current_model.as_deref(), Some("gpt-5.4"));
        assert_eq!(caps.current_effort_id.as_deref(), Some("low"));
        assert!(caps.effort_in_model_id);
    }

    /// A `session/set_config_option` echo speaks only about the option it
    /// changed. DeepSeek Harness echoes `configOptions` alone, so without this a
    /// model or effort switch would drop the plan/build mode chip.
    #[test]
    fn a_config_option_echo_keeps_what_it_did_not_mention() {
        let prev = parse_session_capabilities(&json!({
            "sessionId": "s1",
            "modes": {
                "availableModes": [
                    { "id": "default", "name": "常规" },
                    { "id": "plan", "name": "计划" }
                ],
                "currentModeId": "plan"
            },
            "configOptions": [{
                "id": "model", "name": "模型", "category": "model", "type": "select",
                "currentValue": "m1",
                "options": [
                    { "value": "m1", "name": "M1" },
                    { "value": "m2", "name": "M2" }
                ]
            }]
        }));
        let mut echo = parse_session_capabilities(&json!({
            "sessionId": "s1",
            "configOptions": [{
                "id": "model", "name": "模型", "category": "model", "type": "select",
                "currentValue": "m2",
                "options": [
                    { "value": "m1", "name": "M1" },
                    { "value": "m2", "name": "M2" }
                ]
            }]
        }));
        assert!(echo.modes.is_empty() && echo.current_mode.is_none());

        carry_forward_unsaid(&mut echo, &prev);
        assert_eq!(
            echo.modes.iter().map(|m| m.id.clone()).collect::<Vec<_>>(),
            vec!["default", "plan"]
        );
        assert_eq!(echo.current_mode.as_deref(), Some("plan"));
        // The echo is still the authority on what it did mention.
        assert_eq!(echo.current_model.as_deref(), Some("m2"));
    }

    /// The Composer's permission chip sends the logical knob (`permission`); the
    /// wire id has to be the one the agent advertised. Sending an invented
    /// `permission` id instead gets -32602 from DeepSeek Harness.
    #[test]
    fn a_permission_change_routes_to_the_advertised_option_id() {
        let caps = parse_session_capabilities(&deepseek_session_new());
        let updates =
            expand_config_updates(&json!({ "permission": "read-only" }), Some(&caps)).unwrap();
        assert_eq!(updates.len(), 1);
        assert_eq!(updates[0].target, ConfigTarget::Permission);
        assert_eq!(updates[0].config_id.as_deref(), Some("sandbox"));
        assert_eq!(updates[0].value, json!("read-only"));
        assert!(config_id_is_advertised(
            Some(&caps),
            ConfigTarget::Permission,
            "sandbox"
        ));

        // An agent with no such option must not be sent a fabricated id; the
        // value rejection that follows is the honest answer.
        let none = expand_config_updates(&json!({ "permission": "read-only" }), None).unwrap();
        assert_eq!(none[0].target, ConfigTarget::Permission);
        assert_eq!(none[0].config_id, None);
    }

    /// DeepSeek Harness answers `session/set_config_option` with `configOptions`
    /// alone — the pre-v2 `modes` field is not in the echo. Re-classifying from
    /// scratch let the sandbox select (category "mode") claim the plan/build
    /// knob, which showed up live as the mode chip flipping 常规 → 可写工作区 on
    /// the first model change.
    #[test]
    fn a_config_option_echo_cannot_reassign_a_knob() {
        let prev = parse_session_capabilities(&deepseek_session_new());
        let echo = json!({
            "sessionId": "s1",
            "configOptions": deepseek_config_options("deepseek-official::deepseek-v4-pro"),
        });

        let next = parse_session_capabilities_after(&echo, Some(&prev));
        assert_eq!(
            next.current_model.as_deref(),
            Some("deepseek-official::deepseek-v4-pro")
        );
        assert_eq!(next.model_config_id.as_deref(), Some("model"));
        assert_eq!(next.effort_config_id.as_deref(), Some("reasoning"));
        // Nothing in the echo speaks for the mode knob.
        assert!(next.modes.is_empty());
        assert!(next.current_mode.is_none());
        assert_eq!(next.mode_config_id, None);

        let mut merged = next;
        carry_forward_unsaid(&mut merged, &prev);
        assert_eq!(
            merged
                .modes
                .iter()
                .map(|m| m.id.clone())
                .collect::<Vec<_>>(),
            vec!["default", "plan"]
        );
        assert_eq!(merged.current_mode.as_deref(), Some("default"));
    }

    #[test]
    fn exit_plan_mode_response_maps_each_decision() {
        let approve = build_exit_plan_mode_response("approve", None);
        assert_eq!(approve["outcome"], json!("approved"));
        assert_eq!(approve["feedback"], json!(""));
        assert!(approve.get("decision").is_none());

        let changes = build_exit_plan_mode_response("request_changes", Some("  use SSE  "));
        assert_eq!(changes["outcome"], json!("keep_planning"));
        assert_eq!(changes["feedback"], json!("use SSE"));

        let abandon = build_exit_plan_mode_response("abandon", None);
        assert_eq!(abandon["outcome"], json!("abandoned"));

        let disconnect = exit_plan_mode_disconnect_response();
        assert_eq!(disconnect["outcome"], json!("keep_planning"));
    }

    #[test]
    fn exit_plan_mode_parse_accepts_empty_plan() {
        let (plan, tc) = parse_exit_plan_mode_request(&json!({
            "sessionId": "s",
            "toolCallId": "call-1",
            "planContent": "# Plan\n- a"
        }));
        assert_eq!(plan, "# Plan\n- a");
        assert_eq!(tc.as_deref(), Some("call-1"));

        let (plan, tc) = parse_exit_plan_mode_request(&json!({ "sessionId": "s" }));
        assert!(plan.is_empty());
        assert!(tc.is_none());
    }

    /// Grok rejects any result missing the internally-tagged `outcome` field.
    #[test]
    fn ask_user_question_result_has_outcome_tag() {
        let declined = build_ask_user_question_result(json!([]), true);
        assert_eq!(declined, json!({ "outcome": "cancelled" }));

        let accepted = build_ask_user_question_result(
            json!([
                {
                    "question": "Which approach?",
                    "selected": ["Plan first", "Also ship"]
                },
                {
                    "question": "Color?",
                    "selected": ["Blue"]
                },
                {
                    "question": "Anything else?",
                    "selected": [],
                    "typed": "Purple"
                },
                {
                    "question": "Notes?",
                    "selected": ["Red"],
                    "note": "偏亮"
                }
            ]),
            false,
        );
        assert_eq!(accepted["outcome"], json!("accepted"));
        // Multi-select stays an array (labels may contain ", "), 「其他」 is a
        // free string, 「补充」 rides in annotations.
        assert_eq!(
            accepted["answers"],
            json!({
                "Which approach?": ["Plan first", "Also ship"],
                "Color?": "Blue",
                "Anything else?": "Purple",
                "Notes?": "Red",
            })
        );
        assert_eq!(
            accepted["annotations"],
            json!({ "Notes?": { "notes": "偏亮" } })
        );
    }

    #[test]
    fn parse_antigravity_ask_detects_interaction_request() {
        let ask = parse_antigravity_ask(&json!({
            "toolCall": {
                "toolCallId": "interaction_1a2b3c4d",
                "kind": "other",
                "status": "pending",
                "rawInput": {},
                "title": "Which approach?"
            },
            "options": [
                { "optionId": "a", "name": "Plan first" },
                { "optionId": "b", "name": "Just ship" }
            ]
        }));
        let ask = ask.expect("interaction request parses");
        assert_eq!(ask.tool_call_id, "interaction_1a2b3c4d");
        assert_eq!(ask.question, "Which approach?");
        assert_eq!(
            ask.options,
            vec![
                ("Plan first".to_string(), "a".to_string()),
                ("Just ship".to_string(), "b".to_string()),
            ]
        );

        // A normal permission prompt (not interaction_*) stays a permission card.
        assert!(parse_antigravity_ask(&json!({
            "toolCall": { "toolCallId": "call-1", "title": "Approve plan" },
            "options": [
                { "optionId": "allow", "name": "Allow" },
                { "optionId": "deny", "name": "Deny" }
            ]
        })).is_none());

        // kind != "other" is not an ask.
        assert!(parse_antigravity_ask(&json!({
            "toolCall": {
                "toolCallId": "interaction_1a2b3c4d",
                "kind": "bash",
                "status": "pending",
                "rawInput": {},
                "title": "Q?"
            },
            "options": [
                { "optionId": "a", "name": "A" },
                { "optionId": "b", "name": "B" }
            ]
        })).is_none());
    }

    #[test]
    fn antigravity_ask_response_maps_label_to_option_id() {
        let options = vec![
            ("Plan first".to_string(), "a".to_string()),
            ("Just ship".to_string(), "b".to_string()),
        ];
        let answered = build_antigravity_ask_response(
            &options,
            &json!([{ "question": "Which approach?", "selected": ["Just ship"] }]),
            false,
        );
        assert_eq!(
            answered,
            json!({ "outcome": { "outcome": "selected", "optionId": "b" } })
        );

        // Declined → cancelled, and an unmapped/free-text label never fakes an option.
        assert_eq!(
            build_antigravity_ask_response(&options, &json!([]), true),
            json!({ "outcome": { "outcome": "cancelled" } })
        );
        assert_eq!(
            build_antigravity_ask_response(&options, &json!([{ "selected": ["nope"] }]), false),
            json!({ "outcome": { "outcome": "cancelled" } })
        );
    }

    /// Stands in for an agent that stopped draining its stdin: every write parks.
    struct WedgedPipe(Receiver<()>);

    impl Write for WedgedPipe {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            let _ = self.0.recv(); // never signalled — parks like a full pipe
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn enqueue_never_blocks_on_a_wedged_pipe() {
        // Held, not dropped: dropping the sender would let `recv` return.
        let (_hold_gate_open, gate) = channel::<()>();
        let tx = spawn_stdin_writer(WedgedPipe(gate), "test-session".to_string(), |_| {});

        let start = std::time::Instant::now();
        for _ in 0..64 {
            tx.send(json!({ "jsonrpc": "2.0", "method": "session/cancel" }))
                .expect("enqueue must succeed while the writer is stuck");
        }
        // The old code took the stdin mutex across the write, so the second
        // caller — the cancel trying to rescue the turn — parked with it.
        assert!(
            start.elapsed() < Duration::from_secs(1),
            "enqueueing blocked behind the stuck pipe write"
        );
    }

    fn chunk(update_kind: &str, message_id: &str, text: &str) -> UiEvent {
        UiEvent {
            kind: "notification".to_string(),
            method: Some("session/update".to_string()),
            data: json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "ses_test",
                    "update": {
                        "sessionUpdate": update_kind,
                        "messageId": message_id,
                        "content": { "type": "text", "text": text }
                    }
                }
            }),
        }
    }

    /// The invariant that matters: the user must read exactly what the model
    /// wrote. Merging may change how many events carry it, never the text.
    #[test]
    fn coalescing_preserves_the_text_stream_exactly() {
        let batch = vec![
            chunk("agent_thought_chunk", "m1", "Let"),
            chunk("agent_thought_chunk", "m1", " me"),
            chunk("agent_thought_chunk", "m1", " read"),
            chunk("agent_message_chunk", "m1", "Reading"),
            chunk("agent_message_chunk", "m1", " now"),
            chunk("agent_message_chunk", "m2", "next turn"),
        ];
        let before: String = batch.iter().filter_map(chunk_text).collect();

        let out = coalesce_stream_chunks(batch);

        let after: String = out.iter().filter_map(chunk_text).collect();
        assert_eq!(
            before, after,
            "coalescing must not alter a single character"
        );
        assert_eq!(
            out.len(),
            3,
            "one event per (updateKind, messageId) run, got {:?}",
            out.iter().filter_map(chunk_text).collect::<Vec<_>>()
        );
    }

    #[test]
    fn coalescing_never_reorders_or_merges_across_other_events() {
        let tool_call = UiEvent {
            kind: "notification".to_string(),
            method: Some("session/update".to_string()),
            data: json!({
                "params": { "update": { "sessionUpdate": "tool_call", "status": "pending" } }
            }),
        };
        let batch = vec![
            chunk("agent_thought_chunk", "m1", "a"),
            chunk("agent_thought_chunk", "m1", "b"),
            tool_call,
            chunk("agent_thought_chunk", "m1", "c"),
        ];

        let out = coalesce_stream_chunks(batch);

        assert_eq!(out.len(), 3);
        assert_eq!(chunk_text(&out[0]), Some("ab"));
        assert_eq!(
            out[1].data.pointer("/params/update/sessionUpdate").unwrap(),
            "tool_call",
            "a tool call must stay put — merging across it would reorder the transcript"
        );
        assert_eq!(
            chunk_text(&out[2]),
            Some("c"),
            "text after an interruption must not fold back into text before it"
        );
    }

    #[test]
    fn coalescing_leaves_a_keeping_up_stream_untouched() {
        // One event at a time is the normal case; it must pass through as-is.
        let out = coalesce_stream_chunks(vec![chunk("agent_message_chunk", "m1", "solo")]);
        assert_eq!(out.len(), 1);
        assert_eq!(chunk_text(&out[0]), Some("solo"));
    }

    /// Stands in for a killed agent: the pipe is closed under us.
    struct BrokenPipe;

    impl Write for BrokenPipe {
        fn write(&mut self, _buf: &[u8]) -> std::io::Result<usize> {
            Err(std::io::Error::new(
                std::io::ErrorKind::BrokenPipe,
                "child gone",
            ))
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn a_broken_pipe_is_reported_through_on_fail() {
        let (failed_tx, failed_rx) = channel::<String>();
        let tx = spawn_stdin_writer(BrokenPipe, "test-session".to_string(), move |error| {
            let _ = failed_tx.send(error);
        });

        // Enqueue succeeds — the write has not been attempted yet. That is
        // exactly why the caller cannot be the one to learn it failed.
        tx.send(json!({ "jsonrpc": "2.0", "method": "session/prompt" }))
            .expect("first enqueue is accepted");

        let reported = failed_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("a dropped prompt must be reported, not silently swallowed");
        assert!(!reported.is_empty(), "failure reason should be populated");
    }

    #[test]
    fn enqueue_reports_a_dead_writer() {
        let tx = spawn_stdin_writer(BrokenPipe, "test-session".to_string(), |_| {});

        // Queueing is decoupled from writing, so the failure shows up on a
        // later send — but it must show up, not swallow outbound traffic.
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while tx
            .send(json!({ "jsonrpc": "2.0", "method": "session/cancel" }))
            .is_ok()
        {
            assert!(
                std::time::Instant::now() < deadline,
                "a dead writer thread never surfaced as a send error"
            );
            thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn extract_stop_reason_normalizes_variants() {
        assert_eq!(
            extract_stop_reason(Some(&json!({ "stopReason": "end_turn" }))),
            Some("end_turn")
        );
        assert_eq!(
            extract_stop_reason(Some(&json!({ "stop_reason": "cancelled" }))),
            Some("cancelled")
        );
        assert_eq!(
            extract_stop_reason(Some(&json!({ "stopReason": "maxTokens" }))),
            Some("max_tokens")
        );
        assert_eq!(extract_stop_reason(Some(&json!({}))), None);
    }

    #[test]
    fn acp_ui_target_follows_visible_detached_window() {
        set_detached_visible("s-owner", false);
        assert_eq!(acp_ui_target("s-owner"), "main");
        set_detached_visible("s-owner", true);
        assert_eq!(acp_ui_target("s-owner"), "detached-s-owner");
        unregister_emitter("s-owner");
        assert_eq!(acp_ui_target("s-owner"), "detached-s-owner");
        set_detached_visible("s-owner", false);
        assert_eq!(acp_ui_target("s-owner"), "main");
    }

    #[test]
    fn chunk_defer_tiers() {
        // Focused streams immediately; hidden defers longest; visible-unfocused
        // sits between. Degradation raises every tier, focused included.
        assert_eq!(chunk_defer_ms_for(2, false), 0);
        assert_eq!(chunk_defer_ms_for(1, false), CHUNK_DEFER_VISIBLE_MS);
        assert_eq!(chunk_defer_ms_for(0, false), CHUNK_DEFER_HIDDEN_MS);
        assert_eq!(chunk_defer_ms_for(2, true), CHUNK_DEFER_DEGRADED_MS);
        assert!(chunk_defer_ms_for(1, true) >= CHUNK_DEFER_DEGRADED_MS);
        assert_eq!(
            chunk_defer_ms_for(0, true),
            CHUNK_DEFER_HIDDEN_MS.max(CHUNK_DEFER_DEGRADED_MS)
        );
    }

    #[test]
    fn stream_interest_roundtrip_and_clamp() {
        let sid_hidden = "interest-test-hidden";
        let sid_focus = "interest-test-focus";
        let sid_over = "interest-test-over";
        set_stream_interests(
            &[
                (sid_hidden.to_string(), 0u8),
                (sid_focus.to_string(), 2u8),
                (sid_over.to_string(), 9u8),
            ]
            .into_iter()
            .collect(),
        );
        assert_eq!(
            stream_interest_of(sid_hidden).load(Ordering::Relaxed),
            0,
            "hidden level must persist"
        );
        assert_eq!(
            stream_interest_of(sid_focus).load(Ordering::Relaxed),
            2,
            "focused level must persist"
        );
        assert_eq!(
            stream_interest_of(sid_over).load(Ordering::Relaxed),
            2,
            "out-of-range levels clamp to focused"
        );
        // Unreported sessions keep today's behaviour: full rate.
        assert_eq!(
            stream_interest_of("interest-test-unknown").load(Ordering::Relaxed),
            2
        );
    }

    #[test]
    fn hiding_detached_window_zeroes_stream_interest() {
        set_detached_visible("interest-test-detach", true);
        assert_eq!(
            stream_interest_of("interest-test-detach").load(Ordering::Relaxed),
            2,
            "unreported defaults to focused"
        );
        set_stream_interests(
            &[("interest-test-detach".to_string(), 2u8)]
                .into_iter()
                .collect(),
        );
        set_detached_visible("interest-test-detach", false);
        assert_eq!(
            stream_interest_of("interest-test-detach").load(Ordering::Relaxed),
            0,
            "hiding the detached window must drop interest to hidden"
        );
    }

    #[test]
    fn acp_ui_target_child_follows_parent_window() {
        register_parent_session("s-child", "s-parent");
        set_detached_visible("s-parent", true);
        assert_eq!(acp_ui_target("s-child"), "detached-s-parent");
        set_detached_visible("s-parent", false);
        assert_eq!(acp_ui_target("s-child"), "main");
        unregister_parent_session("s-child");
    }

    #[test]
    fn session_id_from_detached_label_strips_prefix() {
        assert_eq!(
            session_id_from_detached_label("detached-session-1"),
            Some("session-1")
        );
        assert_eq!(session_id_from_detached_label("main"), None);
        assert_eq!(session_id_from_detached_label("detached-"), None);
    }

    /// Per-model "accepts images" is read from whatever shape the agent / its model
    /// catalog uses — never from the model's name.
    #[test]
    fn model_entry_images_reads_the_shapes_catalogs_use() {
        // booleans, on the entry or in _meta
        assert_eq!(
            model_entry_images(&json!({ "modelId": "a", "supportsImage": true })),
            Some(true)
        );
        assert_eq!(
            model_entry_images(&json!({ "modelId": "a", "_meta": { "vision": false } })),
            Some(false)
        );
        // modality lists
        assert_eq!(
            model_entry_images(&json!({ "inputModalities": ["text", "image"] })),
            Some(true)
        );
        assert_eq!(
            model_entry_images(
                &json!({ "_meta": { "modalities": { "input": ["text"], "output": ["text"] } } })
            ),
            Some(false)
        );
        assert_eq!(
            model_entry_images(&json!({ "modalities": ["Text", "IMAGE"] })),
            Some(true)
        );
        // capabilities block
        assert_eq!(
            model_entry_images(&json!({ "capabilities": { "image": true } })),
            Some(true)
        );
        assert_eq!(
            model_entry_images(&json!({ "capabilities": { "input": ["text"] } })),
            Some(false)
        );
        // not said: empty list, unrelated keys, a vision-sounding name
        assert_eq!(model_entry_images(&json!({ "inputModalities": [] })), None);
        assert_eq!(
            model_entry_images(&json!({ "modelId": "deepseek-v4-vision", "name": "Vision" })),
            None
        );
        assert_eq!(model_entry_images(&json!({})), None);
    }

    #[test]
    fn model_images_come_from_the_session_catalog_and_survive_an_echo() {
        let response = json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "grok-4.6",
                "availableModels": [
                    { "modelId": "grok-4.6", "name": "Grok 4.6", "_meta": { "inputModalities": ["text", "image"] } },
                    { "modelId": "text-only", "name": "Text only", "_meta": { "modalities": { "input": ["text"] } } },
                    { "modelId": "silent", "name": "Silent" }
                ]
            }
        });
        let caps = parse_session_capabilities(&response);
        assert_eq!(caps.model_images.get("grok-4.6"), Some(&true));
        assert_eq!(caps.model_images.get("text-only"), Some(&false));
        assert!(
            !caps.model_images.contains_key("silent"),
            "an unstated model stays unknown"
        );
        // a set_config_option echo that says nothing about models keeps the flags
        let mut echo = parse_session_capabilities(&json!({ "sessionId": "s1" }));
        let mut prev = caps.clone();
        prev.agent_prompt_image = Some(false);
        prev.omitted_mcp_servers = vec!["marionette-tools".to_string()];
        carry_forward_unsaid(&mut echo, &prev);
        assert_eq!(echo.model_images.get("grok-4.6"), Some(&true));
        assert_eq!(echo.agent_prompt_image, Some(false));
        assert_eq!(echo.omitted_mcp_servers, prev.omitted_mcp_servers);
        // initialize said nothing → None, not false
        assert_eq!(
            parse_session_capabilities(&json!({ "sessionId": "s1" })).agent_prompt_image,
            None
        );
    }

    #[test]
    fn session_new_retries_only_rejected_parameters() {
        assert!(session_params_rejected(r#"{"code":-32602,"message":"参数有误"}"#));
        assert!(session_params_rejected(r#"{"message":"invalid params: remote server"}"#));
        assert!(!session_params_rejected(r#"{"code":-32001,"data":"Invalid params -32602"}"#));
        assert!(!session_params_rejected("response channel closed"));
        let servers = vec![
            json!({"name":"marionette-tools", "headers":[{"value":"private"}]}),
            json!({"name":"https://example.org/private","command":"private"}),
            json!({"name":"工具\nprivate"}),
        ];
        assert_eq!(mcp_display_names(&servers), ["marionette-tools", "MCP #2", "MCP #3"]);
        let clean = parse_session_capabilities(&json!({"sessionId":"s2"}));
        assert!(serde_json::to_value(clean).unwrap().get("omittedMcpServers").is_none());
    }

    /// deepseek-acp 0.9.0 initialize: close/fork only. No additionalDirectories.
    fn deepseek_initialize() -> Value {
        json!({
            "protocolVersion": 1,
            "agentInfo": { "name": "deepseek-acp", "version": "0.9.0" },
            "agentCapabilities": {
                "promptCapabilities": { "image": true, "audio": false, "embeddedContext": true },
                "mcpCapabilities": { "http": true, "sse": false, "acp": false },
                "sessionCapabilities": { "close": {}, "fork": {} }
            }
        })
    }

    /// DSH rejects a non-empty additionalDirectories list on session/new
    /// (`Invalid params: additionalDirectories is not supported`). Sending an
    /// image from outside the project used to grant that folder and reconnect
    /// with the list filled in — the agent never advertised the capability.
    #[test]
    fn session_new_omits_extra_roots_when_agent_did_not_advertise_them() {
        assert!(!advertises_additional_directories(&deepseek_initialize()));
        let params = session_new_params(
            r"D:\Projects\惊蛰",
            &[],
            &[r"C:\Users\me\Pictures".into()],
            advertises_additional_directories(&deepseek_initialize()),
        );
        assert_eq!(
            params.get("cwd").and_then(Value::as_str),
            Some(r"D:\Projects\惊蛰")
        );
        assert!(
            params.get("additionalDirectories").is_none(),
            "DSH session/new must not carry additionalDirectories: {params}"
        );
        assert_eq!(
            params
                .get("mcpServers")
                .and_then(Value::as_array)
                .map(|a| a.len()),
            Some(0)
        );
    }

    #[test]
    fn session_new_includes_extra_roots_only_when_advertised_and_nonempty() {
        let advertised = json!({
            "agentCapabilities": {
                "sessionCapabilities": { "additionalDirectories": {} }
            }
        });
        assert!(advertises_additional_directories(&advertised));
        let with_roots = session_new_params(
            r"D:\proj",
            &[json!({"name": "demo"})],
            &[r"D:\extra".into()],
            true,
        );
        assert_eq!(
            with_roots.get("additionalDirectories"),
            Some(&json!([r"D:\extra"]))
        );
        let empty = session_new_params(r"D:\proj", &[], &[], true);
        assert!(empty.get("additionalDirectories").is_none());
        assert!(!advertises_additional_directories(&json!({
            "agentCapabilities": {
                "sessionCapabilities": { "additionalDirectories": null }
            }
        })));
    }

    /// Claude Code ExitPlanMode is a permission request whose rawInput is
    /// `{plan: "<markdown>"}`. The UI must receive the markdown, not the JSON dump.
    #[test]
    fn claude_code_approve_plan_unwraps_markdown() {
        let params = json!({
            "sessionId": "s1",
            "toolCall": {
                "toolCallId": "call-1",
                "title": "Approve Plan",
                "kind": "other",
                "rawInput": {
                    "plan": "# Chrome/Edge 式标签页\n\n## Context\n\n用户想要连着关。"
                }
            },
            "options": [
                { "optionId": "yes", "name": "Yes, manually approve edits", "kind": "allow_once" },
                { "optionId": "no", "name": "No, keep planning", "kind": "reject_once" }
            ]
        });
        let (title, detail) = permission_summary(&params);
        assert_eq!(title, "Approve Plan");
        let plan = extract_plan_markdown_from_permission(&params).expect("plan markdown");
        assert!(plan.starts_with("# Chrome/Edge"));
        assert!(plan.contains("## Context"));
        assert!(!plan.starts_with('{'), "must not be a JSON dump: {plan}");
        assert_eq!(detail.as_deref(), Some(plan.as_str()));

        // Ordinary file-write permissions must not be treated as a plan.
        let edit = json!({
            "toolCall": {
                "title": "Edit App.tsx",
                "rawInput": { "path": "src/app/App.tsx", "content": "hello" }
            }
        });
        assert!(extract_plan_markdown_from_permission(&edit).is_none());
        let (edit_title, edit_detail) = permission_summary(&edit);
        assert_eq!(edit_title, "Edit App.tsx");
        assert!(
            edit_detail.as_deref().unwrap_or("").contains("App.tsx"),
            "edit detail should still mention the path/input: {edit_detail:?}"
        );
    }

    /// Codex PlanReviewReporter (codex-acp 2.2.2) maps `input: {plan}` to
    /// `toolCall.rawInput` and titles the permission "Implement this plan?".
    #[test]
    fn codex_implement_plan_unwraps_markdown() {
        let params = json!({
            "sessionId": "s1",
            "toolCall": {
                "toolCallId": "plan-review:item-1",
                "title": "Implement this plan?",
                "kind": "switch_mode",
                "status": "pending",
                "rawInput": { "plan": "# Ship it\n\n- step" }
            },
            "options": [
                { "optionId": "implement_plan", "name": "Yes, implement this plan", "kind": "allow_once" },
                { "optionId": "revise_plan", "name": "No, and tell Codex what to do differently", "kind": "reject_once" }
            ]
        });
        let plan = extract_plan_markdown_from_permission(&params).expect("codex plan");
        assert_eq!(plan, "# Ship it\n\n- step");
        let (title, detail) = permission_summary(&params);
        assert_eq!(title, "Implement this plan?");
        assert_eq!(detail.as_deref(), Some("# Ship it\n\n- step"));
    }

    fn codex_catalog_test_dir(tag: &str) -> PathBuf {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock after epoch")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "marionette-codex-{tag}-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("create codex catalog test dir");
        dir
    }

    #[test]
    fn codex_catalog_output_tolerates_bom_and_wrapper_logs() {
        let plain = r#"{"models":[{"slug":"gpt-6.3-astra"}]}"#;
        assert_eq!(
            parse_codex_catalog_output(plain).unwrap()["models"][0]["slug"],
            "gpt-6.3-astra"
        );

        let with_bom = format!("\u{feff}{plain}");
        assert!(parse_codex_catalog_output(&with_bom).is_ok());

        let wrapped = format!("loading catalog...\n{plain}\ncatalog ready\n");
        assert!(parse_codex_catalog_output(&wrapped).is_ok());

        for invalid in ["", "not json", "{}", "{\"models\":[]}", "{\"models\":[{"] {
            assert!(
                parse_codex_catalog_output(invalid).is_err(),
                "invalid output must be rejected: {invalid:?}"
            );
        }
    }

    #[test]
    fn codex_catalog_file_is_content_addressed_and_leaves_no_temp_files() {
        let dir = codex_catalog_test_dir("cache");
        let first = json!({
            "models": [{ "slug": "gpt-6.3-astra", "context_window": 1000000 }]
        });
        let second = json!({
            "models": [{ "slug": "gpt-6.3-astra", "context_window": 2000000 }]
        });

        let first_path = write_codex_model_catalog_at(&dir, &first).unwrap();
        let same_path = write_codex_model_catalog_at(&dir, &first).unwrap();
        let second_path = write_codex_model_catalog_at(&dir, &second).unwrap();

        assert_eq!(first_path, same_path, "identical catalogs reuse one file");
        assert_ne!(first_path, second_path, "changed catalogs get a new file");
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(&first_path).unwrap()).unwrap(),
            first
        );
        assert!(first_path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with("codex-models-") && name.ends_with(".json")));
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.path().extension().and_then(|ext| ext.to_str()) == Some("tmp"))
            .map(|entry| entry.path())
            .collect();
        assert!(leftovers.is_empty(), "temporary catalog files leaked: {leftovers:?}");

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn codex_catalog_detection_honors_global_and_trusted_project_layers() {
        let dir = codex_catalog_test_dir("config-layers");
        let global_home = dir.join("home-global");
        fs::create_dir_all(&global_home).unwrap();
        fs::write(
            global_home.join("config.toml"),
            "model_catalog_json = 'C:/catalogs/global.json'\n",
        )
        .unwrap();
        assert!(codex_config_layers_define_model_catalog_at(
            &global_home,
            &dir.join("anywhere")
        ));

        let project = dir.join("trusted-project");
        let nested = project.join("src").join("nested");
        fs::create_dir_all(project.join(".git")).unwrap();
        fs::create_dir_all(project.join(".codex")).unwrap();
        fs::create_dir_all(&nested).unwrap();
        fs::write(
            project.join(".codex").join("config.toml"),
            "model_catalog_json = 'project.json'\n",
        )
        .unwrap();

        let trusted_home = dir.join("home-trusted");
        fs::create_dir_all(&trusted_home).unwrap();
        let root_for_toml = project.to_string_lossy().replace('\\', "/");
        fs::write(
            trusted_home.join("config.toml"),
            format!("[projects.\"{root_for_toml}\"]\ntrust_level = \"trusted\"\n"),
        )
        .unwrap();
        assert!(codex_config_layers_define_model_catalog_at(
            &trusted_home,
            &nested
        ));

        let untrusted_home = dir.join("home-untrusted");
        fs::create_dir_all(&untrusted_home).unwrap();
        fs::write(untrusted_home.join("config.toml"), "").unwrap();
        assert!(!codex_config_layers_define_model_catalog_at(
            &untrusted_home,
            &nested
        ));

        let non_git = dir.join("not-a-repo");
        fs::create_dir_all(non_git.join(".codex")).unwrap();
        fs::write(
            non_git.join(".codex").join("config.toml"),
            "model_catalog_json = 'ignored.json'\n",
        )
        .unwrap();
        let non_git_home = dir.join("home-non-git");
        fs::create_dir_all(&non_git_home).unwrap();
        let non_git_for_toml = non_git.to_string_lossy().replace('\\', "/");
        fs::write(
            non_git_home.join("config.toml"),
            format!("[projects.'{non_git_for_toml}']\ntrust_level = \"trusted\"\n"),
        )
        .unwrap();
        assert!(!codex_config_layers_define_model_catalog_at(
            &non_git_home,
            &non_git
        ));

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn attachment_refusal_reports_ordinal_without_leaking_or_renumbering_paths() {
        let dir = std::env::temp_dir().join(crate::chief::types::short_id("acp-image"));
        std::fs::create_dir_all(&dir).unwrap();
        let first = dir.join("one.png");
        let second = dir.join("secret-name.png");
        std::fs::write(&first, [1, 2, 3]).unwrap();
        let paths = [first.to_string_lossy().to_string(), second.to_string_lossy().to_string()];
        assert!(prepare_images(&[], false).unwrap().is_empty());
        assert!(prepare_images(&paths, false).is_err());
        let absent = prepare_images(&paths, true).unwrap_err();
        assert!(absent.contains("#2") && !absent.contains("secret-name"), "{absent}");
        let empty = std::fs::File::create(&second).unwrap();
        assert!(prepare_images(&paths, true).unwrap_err().contains("#2"));
        empty.set_len(12 * 1024 * 1024 + 1).unwrap();
        drop(empty);
        let oversized = prepare_images(&paths, true).unwrap_err();
        assert!(oversized.contains("#2") && oversized.contains("12 MB"), "{oversized}");
        std::fs::write(&second, [4, 5, 6]).unwrap();
        let blocks = prepare_images(&paths, true).unwrap();
        assert_eq!(blocks[0]["data"], "AQID");
        assert_eq!(blocks[1]["data"], "BAUG");
        std::fs::remove_dir_all(dir).unwrap();
    }
