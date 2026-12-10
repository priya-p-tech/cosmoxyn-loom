use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

use serde_json::json;

use super::*;
use crate::{
    loom_mock::{MockHttp, Reply, rt},
    youtube::{
        fake::{self, FakeServer},
        record::{NewVideo, RecordApi, RecordError},
        state::{LoomUpload, Origin},
    },
};

const VIDEO: &str = include_str!("../../../../loom-server/contract/fixtures/video.json");
const VIDEO_DETAIL: &str =
    include_str!("../../../../loom-server/contract/fixtures/video-detail.json");
const VIDEO_LIST: &str = include_str!("../../../../loom-server/contract/fixtures/video-list.json");
const COMMENT_LIST: &str =
    include_str!("../../../../loom-server/contract/fixtures/comment-list.json");
const ERROR_UNAUTHORIZED: &str =
    include_str!("../../../../loom-server/contract/fixtures/error-unauthorized.json");
const ERROR_VALIDATION: &str =
    include_str!("../../../../loom-server/contract/fixtures/error-validation.json");
const ERROR_CONFLICT: &str =
    include_str!("../../../../loom-server/contract/fixtures/error-conflict.json");

const FIRST_ID: &str = "Q2xk3_9aZtLm0PqR";
const FIXTURE_WATCH: &str = "https://cosmoxyn-loom-api.onrender.com/v/Q2xk3_9aZtLm0PqR";

fn fixture(text: &str) -> Value {
    serde_json::from_str(text).unwrap()
}

fn comments() -> Vec<Comment> {
    serde_json::from_str::<CommentList>(COMMENT_LIST)
        .unwrap()
        .items
}

fn api(url: &str) -> TeamApi {
    TeamApi::new(url, "k", WakePolicy::FAST)
}

fn second_page() -> Value {
    let mut list = fixture(VIDEO_LIST);
    let mut item = list["items"][1].clone();
    item["id"] = json!("c8Zu1-RoX5fSa0Yd");
    item["watchUrl"] = json!("not a url");
    item["title"] = json!("Older video");
    list["items"] = json!([item]);
    list["nextCursor"] = Value::Null;
    list
}

#[test]
fn deserializes_server_contract_fixtures() {
    let video: Video = serde_json::from_str(VIDEO).unwrap();
    assert_eq!(video.id, FIRST_ID);
    assert_eq!(video.watch_url, FIXTURE_WATCH);
    assert_eq!(video.title, "Invoice flow walkthrough");
    assert_eq!(video.duration_sec, 312);
    assert_eq!(video.owner.display_name(), "Ana Rao");
    assert!(video.is_owner);
    assert!(video.has_transcript);
    assert_eq!(video.comment_count, 3);
    assert_eq!(video.created_at, "2026-12-10T09:20:11.000Z");
    assert_eq!(video.transcript, None);

    let detail: Video = serde_json::from_str(VIDEO_DETAIL).unwrap();
    assert_eq!(
        detail.transcript.as_deref(),
        Some("Open the invoices tab.\nThis total looks wrong.")
    );

    let page: VideoPage = serde_json::from_str(VIDEO_LIST).unwrap();
    assert_eq!(page.items.len(), 2);
    assert_eq!(page.items[1].title, "हिंदी डेमो: export settings");
    assert_eq!(page.items[1].owner.display_name(), "raj@cosmoxyn.com");
    assert!(!page.items[1].is_owner);
    assert!(page.next_cursor.is_some());

    let comments = comments();
    assert_eq!(comments.len(), 5);
    assert_eq!(comments[0].time_sec, Some(134));
    assert_eq!(comments[1].time_sec, None);
    assert_eq!(
        comments[2].parent_id.as_deref(),
        Some("665f1d009b1e8a3f4c2d1a10")
    );
    assert!(comments[3].deleted);
    assert_eq!(comments[3].author, None);
    assert_eq!(comments[3].body, "");
}

#[test]
fn lists_paginates_with_cursor() {
    rt().block_on(async {
        let cursor = fixture(VIDEO_LIST)["nextCursor"]
            .as_str()
            .unwrap()
            .to_string();
        let expected = cursor.clone();
        let mock = MockHttp::start(move |request| match request.query("cursor") {
            None => Reply::json(200, fixture(VIDEO_LIST)),
            Some(cursor) if cursor == expected => Reply::json(200, second_page()),
            Some(_) => Reply::json(400, json!({ "error": "invalid_cursor" })),
        })
        .await;
        let api = api(&mock.url);
        let first = api.list_videos(&ListQuery::default()).await.unwrap();
        assert_eq!(
            first
                .items
                .iter()
                .map(|video| video.id.as_str())
                .collect::<Vec<_>>(),
            vec![FIRST_ID, "b7Yt0-QnW4eRz9Xc"]
        );
        assert_eq!(first.items[0].watch_url, FIXTURE_WATCH);
        assert_eq!(first.next_cursor.as_deref(), Some(cursor.as_str()));

        let second = api
            .list_videos(&ListQuery {
                cursor: first.next_cursor.clone(),
                ..ListQuery::default()
            })
            .await
            .unwrap();
        assert_eq!(second.items.len(), 1);
        assert_eq!(second.items[0].title, "Older video");
        assert_eq!(
            second.items[0].watch_url,
            format!("{}/v/c8Zu1-RoX5fSa0Yd", mock.url)
        );
        assert_eq!(second.next_cursor, None);

        let requests = mock.requests();
        assert_eq!(requests.len(), 2);
        for request in &requests {
            assert_eq!(request.method, "GET");
            assert_eq!(request.path(), "/api/videos");
            assert_eq!(request.bearer(), Some("k"));
            assert_eq!(request.query("limit").as_deref(), Some("50"));
            assert_eq!(request.query("q"), None);
            assert_eq!(request.query("owner"), None);
        }
        assert_eq!(requests[0].query("cursor"), None);
        assert_eq!(requests[1].query("cursor"), Some(cursor));
    });
}

#[test]
fn search_sends_q() {
    rt().block_on(async {
        let mock =
            MockHttp::start(|_| Reply::json(200, json!({ "items": [], "nextCursor": null }))).await;
        let api = api(&mock.url);
        let long = "é".repeat(150);
        for q in ["  total & 50%  ", "   ", long.as_str()] {
            let page = api
                .list_videos(&ListQuery {
                    q: Some(q.to_string()),
                    owner_me: true,
                    cursor: Some(String::new()),
                })
                .await
                .unwrap();
            assert!(page.items.is_empty());
        }
        let requests = mock.requests();
        assert_eq!(requests[0].query("q").as_deref(), Some("total & 50%"));
        assert_eq!(requests[1].query("q"), None);
        assert_eq!(requests[2].query("q"), Some("é".repeat(100)));
        for request in &requests {
            assert_eq!(request.query("owner").as_deref(), Some("me"));
            assert_eq!(request.query("cursor"), None);
            assert_eq!(request.bearer(), Some("k"));
        }
    });
}

#[test]
fn parses_comments_and_replies() {
    rt().block_on(async {
        let mock = MockHttp::start(|request| match request.path() {
            "/api/videos/Q2xk3_9aZtLm0PqR/comments" => Reply::json(200, fixture(COMMENT_LIST)),
            "/api/videos/Q2xk3_9aZtLm0PqR" => Reply::json(200, fixture(VIDEO_DETAIL)),
            _ => Reply::json(404, json!({ "error": "not_found" })),
        })
        .await;
        let api = api(&mock.url);
        let listed = api.list_comments(FIRST_ID).await.unwrap();
        assert_eq!(listed, comments());
        let video = api.get_video(FIRST_ID).await.unwrap();
        assert!(
            video
                .transcript
                .unwrap()
                .starts_with("Open the invoices tab.")
        );
        assert_eq!(video.watch_url, FIXTURE_WATCH);
        assert_eq!(
            api.list_comments("someone/else").await,
            Err(TeamApiError::NotFound)
        );
        assert_eq!(api.get_video("").await, Err(TeamApiError::NotFound));
        let paths: Vec<String> = mock
            .requests()
            .iter()
            .map(|request| request.target.clone())
            .collect();
        assert_eq!(
            paths,
            vec![
                "/api/videos/Q2xk3_9aZtLm0PqR/comments".to_string(),
                "/api/videos/Q2xk3_9aZtLm0PqR".to_string(),
                "/api/videos/someone%2Felse/comments".to_string(),
            ]
        );
        assert!(
            mock.requests()
                .iter()
                .all(|request| request.bearer() == Some("k"))
        );
    });
}

#[test]
fn groups_flat_comments_into_threads() {
    let grouped = threads(comments());
    let top: Vec<(&str, Option<u32>)> = grouped
        .iter()
        .map(|thread| (thread.comment.id.as_str(), thread.comment.time_sec))
        .collect();
    assert_eq!(
        top,
        vec![
            ("665f1d009b1e8a3f4c2d1a11", None),
            ("665f1d009b1e8a3f4c2d1a10", Some(134)),
            ("665f1d009b1e8a3f4c2d1a13", Some(250)),
        ]
    );
    assert!(grouped[0].replies.is_empty());
    assert_eq!(grouped[1].replies.len(), 1);
    assert_eq!(grouped[1].replies[0].body, "Fixed in the next build");
}

#[test]
fn threads_sort_replies_by_time_and_keep_orphans() {
    let comment = |id: &str, parent: Option<&str>, time: Option<u32>, at: &str| Comment {
        id: id.into(),
        parent_id: parent.map(str::to_string),
        time_sec: time,
        body: id.into(),
        author: None,
        created_at: at.into(),
        deleted: false,
    };
    let grouped = threads(vec![
        comment("b", None, Some(5), "2026-12-10T10:00:02.000Z"),
        comment("a", None, Some(5), "2026-12-10T10:00:01.000Z"),
        comment("r2", Some("a"), None, "2026-12-10T10:00:09.000Z"),
        comment("r1", Some("a"), None, "2026-12-10T10:00:03.000Z"),
        comment("orphan", Some("gone"), None, "2026-12-10T10:00:04.000Z"),
    ]);
    let ids: Vec<&str> = grouped
        .iter()
        .map(|thread| thread.comment.id.as_str())
        .collect();
    assert_eq!(ids, vec!["orphan", "a", "b"]);
    let replies: Vec<&str> = grouped[1]
        .replies
        .iter()
        .map(|reply| reply.id.as_str())
        .collect();
    assert_eq!(replies, vec!["r1", "r2"]);
    assert!(threads(Vec::new()).is_empty());
}

#[test]
fn deleted_parent_keeps_replies() {
    let grouped = threads(comments());
    let deleted = grouped
        .iter()
        .find(|thread| thread.comment.deleted)
        .unwrap();
    assert_eq!(deleted.comment.author, None);
    assert_eq!(deleted.replies.len(), 1);
    assert_eq!(
        deleted.replies[0].body,
        "Reply kept after its parent was deleted"
    );
}

#[test]
fn maps_401_403_404_400_429() {
    rt().block_on(async {
        let mock = MockHttp::start(|request| match request.path() {
            "/api/videos/s401" => Reply::json(401, fixture(ERROR_UNAUTHORIZED)),
            "/api/videos/s403" => Reply::json(403, json!({ "error": "forbidden" })),
            "/api/videos/s404" => Reply::json(404, json!({ "error": "not_found" })),
            "/api/videos/s400" => Reply::json(400, fixture(ERROR_VALIDATION)),
            "/api/videos/s400-field" => {
                Reply::json(400, json!({ "error": "invalid_request", "field": "title" }))
            }
            "/api/videos/s400-code" => Reply::json(400, json!({ "error": "invalid_cursor" })),
            "/api/videos/s400-text" => Reply::text(400, "bad"),
            "/api/videos/s409" => Reply::json(409, fixture(ERROR_CONFLICT)),
            "/api/videos/s429" => Reply::json(429, json!({ "error": "rate_limited" })),
            "/api/videos/s500" => Reply::json(500, json!({ "error": "internal" })),
            "/api/videos/s418" => Reply::status(418),
            "/api/videos/garbage" => Reply::text(200, "{not json"),
            _ => Reply::status(500),
        })
        .await;
        let api = api(&mock.url);
        let cases = [
            ("s401", TeamApiError::SignedOut),
            ("s403", TeamApiError::Forbidden),
            ("s404", TeamApiError::NotFound),
            (
                "s400",
                TeamApiError::Validation("Title can't be empty".into()),
            ),
            ("s400-field", TeamApiError::Validation("title".into())),
            (
                "s400-code",
                TeamApiError::Validation("invalid_cursor".into()),
            ),
            ("s400-text", TeamApiError::Validation("HTTP 400".into())),
            (
                "s409",
                TeamApiError::Validation(
                    "This Idempotency-Key was already used for a different comment".into(),
                ),
            ),
            ("s429", TeamApiError::RateLimited),
            ("s500", TeamApiError::Server(500, "internal".into())),
            ("s418", TeamApiError::Server(418, String::new())),
            ("garbage", TeamApiError::Decode("video".into())),
        ];
        for (id, expected) in cases {
            assert_eq!(api.get_video(id).await, Err(expected), "{id}");
        }
        assert_eq!(mock.count("GET", "/api/videos/"), 12);
        assert_eq!(TeamApiError::SignedOut.code(), "signed_out");
        assert_eq!(TeamApiError::ServerWaking.code(), "server_waking");
        assert_eq!(TeamApiError::Server(500, String::new()).code(), "server");
    });
}

#[test]
fn retries_through_cold_start_then_succeeds() {
    rt().block_on(async {
        let calls = Arc::new(AtomicUsize::new(0));
        let counter = calls.clone();
        let mock = MockHttp::start(move |_| match counter.fetch_add(1, Ordering::SeqCst) {
            0 => Reply::Reset,
            1 => Reply::status(503),
            2 => Reply::status(502),
            3 => Reply::Delay(Duration::from_secs(2), Box::new(Reply::status(200))),
            _ => Reply::json(200, fixture(VIDEO_LIST)),
        })
        .await;
        let page = api(&mock.url)
            .list_videos(&ListQuery::default())
            .await
            .unwrap();
        assert_eq!(page.items.len(), 2);
        assert_eq!(calls.load(Ordering::SeqCst), 5);
        assert!(
            mock.requests()
                .iter()
                .all(|request| request.bearer() == Some("k"))
        );
    });
}

#[test]
fn gives_up_after_wake_window() {
    rt().block_on(async {
        let mock = MockHttp::start(|_| Reply::status(503)).await;
        let started = Instant::now();
        let result = api(&mock.url).list_comments(FIRST_ID).await;
        assert_eq!(result, Err(TeamApiError::ServerWaking));
        let elapsed = started.elapsed();
        assert!(elapsed < WakePolicy::FAST.window + Duration::from_millis(400));
        assert!(mock.count("GET", "/api/videos") >= 3);

        let closed = {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            format!("http://{}", listener.local_addr().unwrap())
        };
        assert_eq!(
            api(&closed).list_videos(&ListQuery::default()).await,
            Err(TeamApiError::ServerWaking)
        );
    });
}

#[test]
fn delete_retries_only_when_the_request_was_never_sent() {
    rt().block_on(async {
        let calls = Arc::new(AtomicUsize::new(0));
        let counter = calls.clone();
        let mock = MockHttp::start(move |request| match request.path() {
            "/api/videos/busy" => Reply::status(503),
            "/api/videos/reset" => Reply::Reset,
            "/api/videos/slow" => Reply::Hang,
            "/api/videos/mine" => {
                counter.fetch_add(1, Ordering::SeqCst);
                Reply::status(204)
            }
            "/api/videos/theirs" => Reply::json(403, json!({ "error": "forbidden" })),
            _ => Reply::status(500),
        })
        .await;
        let api = api(&mock.url);
        assert_eq!(api.delete_video("mine").await, Ok(()));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert_eq!(
            api.delete_video("theirs").await,
            Err(TeamApiError::Forbidden)
        );
        assert_eq!(
            api.delete_video("busy").await,
            Err(TeamApiError::ServerWaking)
        );
        assert_eq!(mock.count("DELETE", "/api/videos/busy"), 1);
        assert!(matches!(
            api.delete_video("reset").await,
            Err(TeamApiError::Network(_))
        ));
        assert_eq!(mock.count("DELETE", "/api/videos/reset"), 1);
        assert_eq!(
            api.delete_video("slow").await,
            Err(TeamApiError::Network("timed out".into()))
        );
        assert_eq!(mock.count("DELETE", "/api/videos/slow"), 1);
        assert!(
            mock.requests()
                .iter()
                .all(|request| request.method == "DELETE" && request.bearer() == Some("k"))
        );

        let closed = {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            format!("http://{}", listener.local_addr().unwrap())
        };
        assert_eq!(
            TeamApi::new(&closed, "k", WakePolicy::FAST)
                .delete_video("mine")
                .await,
            Err(TeamApiError::ServerWaking)
        );
    });
}

#[test]
fn base_url_keeps_a_path_prefix_and_trailing_slash() {
    rt().block_on(async {
        let mock = MockHttp::start(|_| Reply::json(200, json!({ "items": [] }))).await;
        let api = TeamApi::new(&format!("{}/loom/", mock.url), "k", WakePolicy::FAST);
        assert!(api.list_comments("x").await.unwrap().is_empty());
        assert_eq!(mock.requests()[0].path(), "/loom/api/videos/x/comments");
        assert!(matches!(
            TeamApi::new("not a url", "k", WakePolicy::FAST)
                .list_videos(&ListQuery::default())
                .await,
            Err(TeamApiError::Network(_))
        ));
    });
}

#[test]
fn search_text_trims_and_cuts_to_100_chars() {
    assert_eq!(search_text("  hi  "), "hi");
    assert_eq!(search_text(&"a".repeat(101)).len(), SEARCH_LIMIT);
    assert_eq!(search_text(&"😀".repeat(120)).chars().count(), SEARCH_LIMIT);
}

#[test]
fn live_wake_policy_matches_the_spec() {
    assert_eq!(WakePolicy::LIVE.window, Duration::from_secs(90));
    assert_eq!(WakePolicy::LIVE.first_delay, Duration::from_secs(1));
    assert_eq!(WakePolicy::LIVE.max_delay, Duration::from_secs(10));
    assert_eq!(WakePolicy::LIVE.request_timeout, Duration::from_secs(30));
}

#[test]
fn create_video_is_idempotent_on_retry() {
    rt().block_on(async {
        let (server, state) = FakeServer::start("k").await;
        let mut upload = LoomUpload::rendering(
            Origin::Editor,
            "Invoice flow",
            "UCchannel",
            "Ana Rao",
            &server.url,
            "user-1",
        );
        upload.duration_sec = Some(12.0);
        let video = NewVideo::build(&upload, "vid1", None);
        let records = RecordApi::new(&server.url, "k");

        fake::lock(&state).fail_with = Some(503);
        let failed = records.create_video(&video).await.unwrap_err();
        assert!(matches!(failed, RecordError::Unavailable(_)));
        assert!(failed.is_retryable());

        fake::lock(&state).fail_with = None;
        let first = records.create_video(&video).await.unwrap();
        let again = records.create_video(&video).await.unwrap();
        assert_eq!(first, again);
        assert_eq!(first.watch_url, format!("{}/v/{}", server.url, first.id));

        let posts = fake::lock(&state).posts.clone();
        assert_eq!(posts.len(), 2);
        assert!(posts.iter().all(|body| body["youtubeVideoId"] == "vid1"));
        assert_eq!(fake::lock(&state).records.len(), 1);
        assert_eq!(server.count("POST", "/api/videos"), 3);
    });
}

#[test]
fn unknown_fields_and_missing_optionals_still_parse() {
    rt().block_on(async {
        let mock = MockHttp::start(|request| match request.path() {
            "/api/videos" => Reply::json(
                200,
                json!({
                    "items": [{
                        "id": "abcdefgh12345678",
                        "title": "No watch link",
                        "durationSec": 0,
                        "owner": { "id": "u", "email": "a@cosmoxyn.com", "avatarColor": "red" },
                        "isOwner": false,
                        "hasTranscript": false,
                        "commentCount": 0,
                        "createdAt": "2026-12-10T09:20:11.000Z",
                        "futureField": { "nested": [1, 2, 3] }
                    }],
                    "total": 1
                }),
            ),
            _ => Reply::json(
                200,
                json!({
                    "items": [{
                        "id": "c1",
                        "body": "bare",
                        "createdAt": "2026-12-10T09:20:11.000Z",
                        "reactions": []
                    }],
                    "hasMore": false
                }),
            ),
        })
        .await;
        let api = api(&mock.url);
        let page = api.list_videos(&ListQuery::default()).await.unwrap();
        assert_eq!(page.next_cursor, None);
        assert_eq!(page.items.len(), 1);
        let video = &page.items[0];
        assert_eq!(video.watch_url, format!("{}/v/abcdefgh12345678", mock.url));
        assert_eq!(video.owner.name, None);
        assert_eq!(video.owner.display_name(), "a@cosmoxyn.com");
        assert_eq!(video.transcript, None);

        let comments = api.list_comments("abcdefgh12345678").await.unwrap();
        assert_eq!(comments.len(), 1);
        let comment = &comments[0];
        assert_eq!(comment.parent_id, None);
        assert_eq!(comment.time_sec, None);
        assert_eq!(comment.author, None);
        assert!(!comment.deleted);
    });
}

#[test]
fn a_watch_url_is_kept_only_when_it_points_at_the_same_video() {
    rt().block_on(async {
        let items = json!([
            { "id": "kept000000000001", "watchUrl": "https://loom.cosmoxyn.com/v/kept000000000001" },
            { "id": "other00000000002", "watchUrl": "https://loom.cosmoxyn.com/v/someone-else" },
            { "id": "script0000000003", "watchUrl": "javascript:alert(1)//v/script0000000003" },
            { "id": "ytlink0000000004", "watchUrl": "https://youtu.be/dQw4w9WgXcQ" },
            { "id": "empty00000000005", "watchUrl": "" }
        ]);
        let items: Vec<Value> = items
            .as_array()
            .unwrap()
            .iter()
            .map(|item| {
                let mut video = fixture(VIDEO);
                video["id"] = item["id"].clone();
                video["watchUrl"] = item["watchUrl"].clone();
                video
            })
            .collect();
        let mock = MockHttp::start(move |_| {
            Reply::json(200, json!({ "items": items.clone(), "nextCursor": null }))
        })
        .await;
        let page = api(&mock.url)
            .list_videos(&ListQuery::default())
            .await
            .unwrap();
        let urls: Vec<&str> = page
            .items
            .iter()
            .map(|video| video.watch_url.as_str())
            .collect();
        assert_eq!(urls[0], "https://loom.cosmoxyn.com/v/kept000000000001");
        for (index, id) in [
            (1, "other00000000002"),
            (2, "script0000000003"),
            (3, "ytlink0000000004"),
            (4, "empty00000000005"),
        ] {
            assert_eq!(urls[index], format!("{}/v/{id}", mock.url));
        }
        assert!(urls.iter().all(|url| !url.contains("youtu")));
    });
}

#[test]
fn ids_are_escaped_as_one_path_segment() {
    rt().block_on(async {
        let mock = MockHttp::start(|_| Reply::json(200, json!({ "items": [] }))).await;
        let api = api(&mock.url);
        assert!(api.list_comments("a b?c#d").await.unwrap().is_empty());
        assert!(api.list_comments("../me").await.unwrap().is_empty());
        let targets: Vec<String> = mock
            .requests()
            .iter()
            .map(|request| request.target.clone())
            .collect();
        assert_eq!(
            targets,
            vec![
                "/api/videos/a%20b%3Fc%23d/comments".to_string(),
                "/api/videos/..%2Fme/comments".to_string(),
            ]
        );
        assert_eq!(api.delete_video("").await, Err(TeamApiError::NotFound));
        assert_eq!(api.list_comments("").await, Err(TeamApiError::NotFound));
        assert_eq!(mock.requests().len(), 2);
    });
}

#[test]
fn redirects_are_not_followed_and_the_key_stays_home() {
    rt().block_on(async {
        let elsewhere = MockHttp::start(|_| Reply::json(200, json!({ "items": [] }))).await;
        let target = format!("{}/api/videos/x/comments", elsewhere.url);
        let mock = MockHttp::start(move |_| Reply::status(302).header("Location", &target)).await;
        assert_eq!(
            api(&mock.url).list_comments("x").await,
            Err(TeamApiError::Server(302, String::new()))
        );
        assert_eq!(mock.requests().len(), 1);
        assert!(elsewhere.requests().is_empty());
    });
}

#[test]
fn client_errors_are_answered_once_without_retry() {
    rt().block_on(async {
        let mock = MockHttp::start(|request| match request.path() {
            "/api/videos/s413" => Reply::json(413, json!({ "error": "payload_too_large" })),
            "/api/videos/s422" => Reply::json(
                422,
                json!({ "error": "invalid_request", "message": "  Too long  " }),
            ),
            "/api/videos/s429" => Reply::json(429, json!({ "error": "rate_limited" })),
            "/api/videos/s404/comments" => Reply::json(404, json!({ "error": "not_found" })),
            "/api/videos/s500" => Reply::json(500, json!({ "error": "internal" })),
            "/api/videos/long" => Reply::json(400, json!({ "message": "x".repeat(1_000) })),
            _ => Reply::status(500),
        })
        .await;
        let api = api(&mock.url);
        assert_eq!(
            api.get_video("s413").await,
            Err(TeamApiError::Validation("payload_too_large".into()))
        );
        assert_eq!(
            api.get_video("s422").await,
            Err(TeamApiError::Validation("Too long".into()))
        );
        assert_eq!(api.get_video("s429").await, Err(TeamApiError::RateLimited));
        assert_eq!(api.list_comments("s404").await, Err(TeamApiError::NotFound));
        assert_eq!(
            api.get_video("s500").await,
            Err(TeamApiError::Server(500, "internal".into()))
        );
        assert_eq!(
            api.get_video("long").await,
            Err(TeamApiError::Validation("x".repeat(300)))
        );
        for path in [
            "/api/videos/s413",
            "/api/videos/s422",
            "/api/videos/s429",
            "/api/videos/s404/comments",
            "/api/videos/s500",
            "/api/videos/long",
        ] {
            assert_eq!(
                mock.requests()
                    .iter()
                    .filter(|request| request.path() == path)
                    .count(),
                1,
                "{path}"
            );
        }
    });
}

#[test]
fn a_reply_that_hangs_past_the_request_timeout_is_retried_for_reads() {
    rt().block_on(async {
        let calls = Arc::new(AtomicUsize::new(0));
        let counter = calls.clone();
        let mock = MockHttp::start(move |_| match counter.fetch_add(1, Ordering::SeqCst) {
            0 => Reply::Hang,
            _ => Reply::json(200, fixture(COMMENT_LIST)),
        })
        .await;
        let listed = api(&mock.url).list_comments(FIRST_ID).await.unwrap();
        assert_eq!(listed, comments());
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    });
}

#[test]
fn every_list_request_asks_for_one_page_of_fifty() {
    rt().block_on(async {
        let mock =
            MockHttp::start(|_| Reply::json(200, json!({ "items": [], "nextCursor": null }))).await;
        let api = api(&mock.url);
        api.list_videos(&ListQuery {
            q: Some("demo".into()),
            owner_me: true,
            cursor: Some("c&d=1".into()),
        })
        .await
        .unwrap();
        let request = &mock.requests()[0];
        assert_eq!(request.query("q").as_deref(), Some("demo"));
        assert_eq!(request.query("owner").as_deref(), Some("me"));
        assert_eq!(request.query("cursor").as_deref(), Some("c&d=1"));
        assert_eq!(request.query("limit").as_deref(), Some("50"));
        assert_eq!(request.query("d"), None);
        assert_eq!(request.header("accept"), Some("application/json"));
    });
}

#[test]
#[ignore = "needs a running loom-server: node scripts/loom-e2e-real-server.mjs"]
fn real_server_lists_gets_comments_and_deletes() {
    let server = std::env::var("LOOM_E2E_REAL_SERVER").expect("LOOM_E2E_REAL_SERVER");
    let identity: serde_json::Value = serde_json::from_slice(
        &std::fs::read(std::env::var("LOOM_E2E_IDENTITY").expect("LOOM_E2E_IDENTITY")).unwrap(),
    )
    .unwrap();
    let id = std::env::var("LOOM_E2E_VIDEO_ID").expect("LOOM_E2E_VIDEO_ID");
    let api = TeamApi::new(
        &server,
        identity["apiKey"].as_str().unwrap(),
        WakePolicy::LIVE,
    );
    rt().block_on(async {
        let page = api.list_videos(&ListQuery::default()).await.unwrap();
        let listed = page.items.iter().find(|video| video.id == id).unwrap();
        assert!(listed.is_owner);
        assert_eq!(listed.watch_url, format!("{server}/v/{id}"));

        let mine = api
            .list_videos(&ListQuery {
                q: Some(listed.title.clone()),
                owner_me: true,
                cursor: None,
            })
            .await
            .unwrap();
        assert!(mine.items.iter().any(|video| video.id == id));
        let none = api
            .list_videos(&ListQuery {
                q: Some("no video has this title zq".into()),
                owner_me: false,
                cursor: None,
            })
            .await
            .unwrap();
        assert!(none.items.is_empty());

        let video = api.get_video(&id).await.unwrap();
        assert_eq!(video.title, listed.title);
        assert!(video.duration_sec >= 1);
        assert!(api.list_comments(&id).await.unwrap().is_empty());

        api.delete_video(&id).await.unwrap();
        assert_eq!(api.get_video(&id).await, Err(TeamApiError::NotFound));
        assert_eq!(api.delete_video(&id).await, Err(TeamApiError::NotFound));
        let after = api.list_videos(&ListQuery::default()).await.unwrap();
        assert!(after.items.iter().all(|video| video.id != id));

        let stranger = TeamApi::new(&server, "loom_not_a_key", WakePolicy::LIVE);
        assert_eq!(
            stranger.list_videos(&ListQuery::default()).await,
            Err(TeamApiError::SignedOut)
        );
    });
}
