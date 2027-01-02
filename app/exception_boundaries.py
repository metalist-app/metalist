"""Selected capture boundaries. New entries require review of operation and error types.

Unknown internal exceptions must propagate. This is deliberately separate from
syntax suppressions and is consumed by runtime capture and the startup gate.
"""

CAPTURE_BOUNDARIES = {
    # Several changes in one request (note_changes.py): a page's malformed change is answered as
    # one at its own route is, and one refused after others leaves those standing.
    'app/api/routes/note_changes.py:checked_fields:invalid': ('ValidationError',),
    'app/api/routes/note_changes.py:changes_view:refusal': ('InputRejected', 'HTTPException'),
    # Password Audit (docs/ui/password-audit.md): Have I Been Pwned is an outside
    # service; when it can't be reached or answers oddly, the audit says the leak check is
    # unavailable and still checks everything else.
    'app/usecases/password_audit.py:_hibp_suffix_counts:capture': ('HTTPError',),
    'app/usecases/password_audit.py:audit_passwords:leak_capture': ('LeakCheckUnavailable',),
    # An Obsidian vault being imported is the user's files: unreadable settings or frontmatter
    # are reported, and the rest of the vault still comes in (PLAN.md).
    'app/services/obsidian_import/vault.py:_read_line_break_setting:settings_capture': ('JSONDecodeError',),
    # A JSON note's text is the user's: what is not JSON, or is nested past the parser, draws as
    # Invalid JSON with why (structured_note_renderers.py).
    'app/services/structured_note_renderers.py:_pretty_print_json:parse_capture': ('JSONDecodeError', 'RecursionError'),
    'app/services/structured_note_renderers.py:_pretty_print_json:layout_capture': ('RecursionError',),
    'app/services/obsidian_import/notes.py:_read_frontmatter:yaml_capture': ('YAMLError',),
    # A key that is not the vault's cannot unwrap its data key: a wrong password, said plainly.
    'app/services/auth_service.py:unwrap_dek_for_key:tag_capture': ('InvalidTag',),
    # Python's in-memory TLS says "I have sent my message and need the answer" by raising: the
    # key exchange check reads that first message (docs/ready-to-build/post-quantum-key-exchange.md).
    'app/security/tls_key_exchange.py:_first_flight:want_read': ('SSLWantReadError',),
    # A snapshot folder with no manifest: unfinished, or removed by the hosted service's uploader a moment ago.
    'app/db/snapshot_area.py:_finished_snapshot_in:no_manifest': ('FileNotFoundError', 'NotADirectoryError'),
    # An unfinished snapshot folder the uploader is removing at the same moment: already gone.
    'app/db/snapshot_area.py:delete_unfinished_snapshot_folders:already_gone': ('FileNotFoundError',),
    'app/db/vault_lock.py:_wait_for_lock:refused': ('OperationalError',),
    # Another MetaList holds the lock on a vault's stored files: how the system says "taken".
    'app/db/copying_lock.py:_is_taken:refused': ('BlockingIOError', 'PermissionError'),
    # A hosted vault's claim file: not there is an answer; an error from the storage is none, and
    # the file is read again (vault_claim.py).
    'app/db/vault_claim.py:_read_claim_file:missing': ('FileNotFoundError',),
    'app/db/vault_claim.py:_try_to_read_claim_file:storage_away': ('OSError',),
    # A hosted snapshot the storage failed is tried again later; the schedule goes on (hosted_snapshot.py).
    'app/services/hosted_snapshot.py:look:storage_failed': ('OSError', 'OperationalError'),
    # After a change the hosted service's storage failed, the vault is read again once it answers.
    'app/services/request_recovery.py:_reload_once_the_storage_answers:storage_away': ('OSError', 'OperationalError'),
    # Whether the hosted service's storage still takes a save is what this asks (storage_watch.py).
    'app/services/storage_watch.py:_try_to_save:failed': ('OperationalError',),
    # A picture's file damaged or gone from the disk: its size is unknown, its note still draws,
    # and the picture's own download says it can't be shown.
    'app/services/file_storage.py:read_picture_size:damaged_file': (
        'BlobFormatError', 'BlobSealError', 'InvalidTag', 'OSError',
    ),
    # A PDF that can't be read keeps no searchable text; it matches by name only.
    'app/services/file_text_worker.py:read_pages:pdf_capture': ('PdfiumError', 'ValueError'),
    'app/services/file_text_worker.py:read_document:document_capture': ('UnreadableDocument',),
    # A PDF that can't be drawn (locked, damaged) keeps its card in a gallery.
    'app/services/pdf_first_page_worker.py:draw_first_page:pdf_capture': ('PdfiumError', 'ValueError'),
    # A search a person wrote in a search link that doesn't parse is compared as text.
    'app/services/search_links.py:search_terms:capture': ('InputRejected',),
    # A Word document is the user's file: a damaged zip or text keeps its card, by name only.
    'app/services/document_text.py:_docx_xml:zip_capture': ('BadZipFile',),
    'app/services/document_text.py:_docx_root:xml_capture': ('ParseError',),
    'app/services/file_view.py:_document_view:document_capture': ('UnreadableDocument',),
    'app/services/document_text.py:require_safe_docx:zip_capture': ('BadZipFile',),
    'app/services/document_text.py:_doc_streams:ole_capture': ('OSError', 'ValueError'),
    # mammoth reading a Word document for its preview: a damaged zip, a missing part or broken XML.
    'app/services/file_view.py:_word_html:mammoth_capture': ('BadZipFile', 'OSError', 'ExpatError'),
    # An imported image that can't be read comes in uncompressed, as it is.
    'app/services/image_compression.py:compressed_image:image_capture': ('DecompressionBombError', 'OSError', 'SyntaxError', 'UnidentifiedImageError', 'ValueError'),
    'app/services/image_compression.py:memory_to_compress:header_capture': ('DecompressionBombError', 'OSError', 'SyntaxError', 'UnidentifiedImageError', 'ValueError'),
    # Web retrieval translates only expected failures from untrusted remote targets.
    'app/services/agent/web_fetch.py:fetch_web_page:target_capture': ('PublicHttpTargetRejected',),
    'app/services/agent/web_fetch.py:_download_one_url:transport_capture': (
        'TimeoutException', 'NetworkError', 'HTTPError',
        'TimeoutException', 'NetworkError', 'ProtocolError',
    ),
    'app/services/agent/web_fetch.py:_extract_pdf_content:pdf_capture': ('PyPdfError',),
    'app/services/agent/web_fetch.py:_decode_web_text:encoding_capture': ('LookupError',),
    'app/services/agent/web_fetch.py:handle_starttag:join_capture': ('ValueError',),
    'app/services/agent/web_actions.py:open_web_pages:evidence_capacity_capture': ('WebEvidenceCapacityError',),
    # A model's tool call is untrusted input; rejected arguments are explained back to the model.
    'app/services/agent/agent_tools.py:parse_tool_call:arguments_capture': ('ValidationError',),
    # In-app updates translate only external transport, installation eligibility and job lookup errors.
    'app/services/app_updates.py:check_for_update:eligibility': ('AppUpdateRejected',),
    'app/services/app_updates.py:job_path:validation': ('ValueError',),
    'app/services/app_updates.py:launch_update_job:launch': ('OSError',),
    'app/api/routes/app_updates.py:check_update:release': ('HTTPError',),
    'app/api/routes/app_updates.py:start_update:admission': ('AppUpdateRejected',),
    'app/api/routes/app_updates.py:update_status:lookup': ('AppUpdateRejected', 'FileNotFoundError'),
    # Release smoke polls only its own disposable HTTP listeners during an actual update.
    'scripts/smoke_self_update.py:_has_updated_namespace:probe_capture': ('HTTPError',),
    # Release smoke cleanup: on Windows an exiting process refuses termination; the wait then checks it stopped.
    'scripts/smoke_installed_package.py:_terminate_on_windows:exit_capture': ('ProcessLookupError', 'PermissionError'),
    # A child can exit between poll and terminate; hung children must be killed and reaped.
    'app/services/namespace_switcher.py:_stop_failed_namespace_launch:terminate_capture': ('ProcessLookupError',),
    'app/services/namespace_switcher.py:_stop_failed_namespace_launch:wait_capture': ('TimeoutExpired',),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/auth.py:_delete_namespace_from_body:delete_capture': ('NamespaceInputRejected', 'FileNotFoundError'),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/auth.py:namespace_delete_job_status:job_record_capture': ('NamespaceInputRejected', 'FileNotFoundError'),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/auth.py:namespace_rename_job_status:job_record_capture': ('NamespaceInputRejected', 'FileNotFoundError'),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/auth.py:open_login_namespace_route:launch_capture': ('NamespaceInputRejected', 'FileNotFoundError'),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/auth.py:open_namespace:launch_capture': ('NamespaceInputRejected', 'FileNotFoundError'),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/auth.py:rename_active_namespace:rename_capture': ('NamespaceInputRejected', 'FileNotFoundError'),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/auth.py:save_namespace_ports:save_capture': ('NamespaceInputRejected', 'FileNotFoundError'),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/notes.py:_resolve_tab_sort_mode:capture': ('InputRejected',),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/notes.py:add_selected_text_tag:capture': ('SelectedTextTagValidationError',),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/notes.py:create_new_tab:capture': ('InputRejected',),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/notes.py:delete_tab:capture': ('InputRejected',),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/notes.py:update_tab_sort_mode:capture': ('InputRejected',),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/notes.py:view_diff:capture': ('InputRejected',),
    # Parse external host, URL, IP or date input at the named boundary.
    'app/api/routes/reminders.py:_parse_date_field:capture': ('ValueError',),
    # Parse external host, URL, IP or date input at the named boundary.
    'app/api/routes/reminders.py:_parse_datetime_field:capture': ('ValueError',),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/reminders.py:_run_action:capture': ('ResourceNotFound', 'InputRejected'),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/reminders.py:create_reminder:capture': ('ResourceNotFound', 'InputRejected'),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/reminders.py:delete_reminder:capture': ('ResourceNotFound', 'InputRejected'),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/reminders.py:evaluate_reminders:capture': ('ResourceNotFound', 'InputRejected'),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/reminders.py:list_reminders:capture': ('ResourceNotFound', 'InputRejected'),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/reminders.py:update_reminder:capture': ('ResourceNotFound', 'InputRejected'),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/api/routes/remote_images.py:proxy_remote_image:fetch_capture': ('RemoteImageFetchError',),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/remote_images.py:proxy_remote_image:resolve_capture': ('ResourceNotFound',),
    # Translate explicitly validated domain input/resource rejection.
    'app/api/routes/remote_images.py:register_remote_images:registration_capture': ('InputRejected',),
    # Translate explicitly validated domain input/resource rejection.
    'app/main.py:namespace_deleted_open_page:job_record_capture': ('NamespaceInputRejected', 'FileNotFoundError'),
    # Translate explicitly validated domain input/resource rejection.
    'app/main.py:namespace_deleted_open_page:launch_capture': ('NamespaceInputRejected', 'FileNotFoundError'),
    # Translate explicitly validated domain input/resource rejection.
    'app/main.py:namespace_deleted_page:job_record_capture': ('NamespaceInputRejected', 'FileNotFoundError'),
    # Translate explicitly validated domain input/resource rejection.
    'app/main.py:namespace_renamed_open_page:job_record_capture': ('NamespaceInputRejected', 'FileNotFoundError'),
    # Translate explicitly validated domain input/resource rejection.
    'app/main.py:namespace_renamed_page:job_record_capture': ('NamespaceInputRejected', 'FileNotFoundError'),
    # Parse external host, URL, IP or date input at the named boundary.
    'app/security/request_hosts.py:_normalize_configured_hostname:normalize_capture': ('ValueError',),
    # Parse external host, URL, IP or date input at the named boundary.
    'app/security/request_hosts.py:_normalize_hostname:ip_capture': ('ValueError',),
    # Parse external host, URL, IP or date input at the named boundary.
    'app/security/request_boundary.py:_parse_host_header:parse_capture': ('ValueError',),
    # Parse external host, URL, IP or date input at the named boundary.
    'app/security/request_boundary.py:_parse_origin:parse_capture': ('ValueError',),
    # MetaList's own certificate or key that does not parse is replaced with a new pair.
    'app/server_runtime.py:_load_own_pair:certificate_capture': ('ValueError',),
    # MetaList's own certificate or key that does not parse is replaced with a new pair.
    'app/server_runtime.py:_load_own_pair:key_capture': ('ValueError',),
    # Parse external host, URL, IP or date input at the named boundary.
    'app/server_runtime.py:_detect_lan_ip:configured_ip_capture': ('ValueError',),
    # Parse external host, URL, IP or date input at the named boundary.
    'app/server_runtime.py:_detect_lan_ip:parsed_ip_capture': ('ValueError',),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/server_runtime.py:_detect_lan_ip:probe_capture': ('OSError',),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/server_runtime.py:_detect_lan_ip:resolve_capture': ('OSError',),
    # Parse external host, URL, IP or date input at the named boundary.
    'app/server_runtime.py:_is_loopback_host:parse_capture': ('ValueError',),
    'app/network_settings.py:_is_ip_address:ip_capture': ('ValueError',),
    # Translate explicitly validated domain input/resource rejection.
    'app/server_runtime.py:_load_all_namespace_launch_profiles:validate_capture': ('NamespaceInputRejected',),
    # Translate explicitly validated domain input/resource rejection.
    'app/server_runtime.py:_parse_namespace_argument:namespace_capture': ('NamespaceInputRejected',),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/latex_rendering.py:render_latex_math_to_html:conversion_capture': ('DenominatorNotFoundError', 'DoubleSubscriptsError', 'DoubleSuperscriptsError', 'ExtraLeftOrMissingRightError', 'InvalidAlignmentError', 'InvalidStyleForGenfracError', 'InvalidWidthError', 'LimitsMustFollowMathOperatorError', 'MissingEndError', 'MissingSuperScriptOrSubscriptError', 'NoAvailableTokensError', 'NumeratorNotFoundError'),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/latex_rendering.py:render_latex_to_html:segment_capture': ('DenominatorNotFoundError', 'DoubleSubscriptsError', 'DoubleSuperscriptsError', 'ExtraLeftOrMissingRightError', 'InvalidAlignmentError', 'InvalidStyleForGenfracError', 'InvalidWidthError', 'LimitsMustFollowMathOperatorError', 'MissingEndError', 'MissingSuperScriptOrSubscriptError', 'NoAvailableTokensError', 'NumeratorNotFoundError'),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/link_titles.py:_fetch_one_url:capture': ('TimeoutException', 'NetworkError', 'HTTPError', 'TimeoutException', 'NetworkError', 'ProtocolError'),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/public_http.py:resolve_public_http_target:resolve_capture': ('gaierror',),
    'app/services/public_http.py:normalize_public_http_url:parse_capture': ('ValueError',),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/public_http.py:connect_tcp:connect_capture': ('ConnectError', 'ConnectTimeout'),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/link_titles.py:fetch_link_title:target_capture': ('PublicHttpTargetRejected',),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/link_titles.py:_fetch_oembed_title:target_capture': ('PublicHttpTargetRejected',),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/link_titles.py:_fetch_oembed_title:json_capture': ('JSONDecodeError', 'UnicodeDecodeError'),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/link_titles.py:_download_oembed:capture': ('TimeoutException', 'NetworkError', 'HTTPError', 'TimeoutException', 'NetworkError', 'ProtocolError'),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/link_icons.py:_download:target_capture': ('PublicHttpTargetRejected',),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/link_icons.py:_request_once:transport_capture': ('TimeoutException', 'NetworkError', 'HTTPError', 'TimeoutException', 'NetworkError', 'ProtocolError'),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/link_icons.py:normalized_icon_png:image_capture': ('DecompressionBombError', 'OSError', 'SyntaxError', 'UnidentifiedImageError', 'ValueError'),
    'app/services/link_icons.py:_svg_icon_png:svg_capture': ('SyntaxError', 'ValueError'),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/namespace_deletion_worker.py:_is_process_running:kill_capture': ('ProcessLookupError', 'PermissionError'),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/namespace_deletion_worker.py:_send_signal_if_running:signal_capture': ('ProcessLookupError',),
    # Record operation failure and re-raise; never resume the failed operation.
    'app/services/namespace_deletion_worker.py:main:main_capture': ('Exception',),
    # Record operation failure and re-raise; never resume the failed operation.
    'app/services/namespace_rename_worker.py:main:main_capture': ('Exception',),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/namespace_runtime_guard.py:inspect_namespace_runtime_legitimacy:database_capture': ('OSError', 'Error'),
    'app/services/namespace_runtime_guard.py:inspect_namespace_runtime_legitimacy:file_capture': ('OSError',),
    # Translate explicitly validated domain input/resource rejection.
    'app/services/namespace_switcher.py:_discover_namespaces:validate_capture': ('NamespaceInputRejected',),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/namespace_switcher.py:_is_process_running:kill_capture': ('ProcessLookupError', 'PermissionError'),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/namespace_switcher.py:_is_tcp_port_open:connect_capture': ('OSError',),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/namespace_switcher.py:_probe_namespace_status:decode_capture': ('UnicodeDecodeError', 'JSONDecodeError'),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/namespace_switcher.py:_probe_namespace_status:request_capture': ('OSError', 'HTTPException'),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/namespace_switcher.py:_read_namespace_launch_log_tail:read_capture': ('OSError',),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/namespace_switcher.py:_send_signal_if_running:signal_capture': ('ProcessLookupError',),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/remote_image_proxy.py:_download_one_url:request_capture': ('TimeoutException', 'NetworkError', 'HTTPError', 'TimeoutException', 'NetworkError', 'ProtocolError'),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/remote_image_proxy.py:_download_one_url:target_rejection_capture': ('PublicHttpTargetRejected',),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/remote_image_proxy.py:_validated_image_mime_type:validation_capture': ('DecompressionBombError', 'OSError', 'SyntaxError', 'UnidentifiedImageError', 'ValueError'),
    # Record operation failure and re-raise; never resume the failed operation.
    'app/services/self_update.py:_back_up_namespaces_before_update:backup_capture': ('OSError', 'Error', 'TarError', 'ValueError', 'RuntimeError'),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/shell_session_service.py:_monitor_run:wait_capture': ('TimeoutExpired',),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/services/shell_session_service.py:_terminate_tree:capture': ('ProcessLookupError',),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'app/startup_shockharness.py:shockharness_report_lines:analysis_capture': ('ShockHarnessError',),
    'main.py:_bind_https_proxy_server:bind_capture': ('OSError',),
    # A vault saved by a newer MetaList: its message for the person, not a traceback.
    'main.py:run_refusing_newer_vaults_plainly:needs_newer_capture': ('VaultNeedsNewerMetaList',),
    # A hosted vault waiting for a confirmed snapshot before it upgrades: its message and its own status.
    'main.py:run_refusing_newer_vaults_plainly:needs_snapshot_capture': ('UpgradeNeedsSnapshot',),
    'main.py:_is_process_running:kill_capture': ('ProcessLookupError', 'PermissionError'),
    # Handle expected external I/O, provider, image or LaTeX parsing failure.
    'main.py:_send_signal_if_running:signal_capture': ('ProcessLookupError',),
}
