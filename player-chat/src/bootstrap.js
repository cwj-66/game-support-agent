(function () {
  var boot = window.__gsaBoot = window.__gsaBoot || {};
  function read(path, attempt) {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 3000);
    return fetch(path, {credentials: 'same-origin', cache: 'no-store', signal: controller.signal})
      .then(function (response) {
        if (!response.ok) { var error = new Error('连接暂未完成'); error.noRetry = response.status < 500; throw error; }
        // Read the full small response before releasing the timeout; preserve the Response API.
        return response.clone().json().then(function () { return response; });
      }).finally(function () { clearTimeout(timer); })
      .catch(function (error) { if (!attempt && !error.noRetry) return read(path, 1); throw error; });
  }
  boot.startedAt = Date.now();
  boot.status = boot.status || read('/api/v1/access/status', 0);
  boot.status.catch(function () {});
  if (/^\/(chat|accounts)\/?$/.test(location.pathname)) {
    boot.players = boot.players || read('/api/v1/demo/players', 0).then(function (response) {
      if (!response.ok) throw new Error('获取测试账号失败，请稍后重试');
      return response.json();
    });
    boot.players.catch(function () {});
  }
})();
