(function () {
  var boot = window.__gsaBoot = window.__gsaBoot || {};
  function read(path) {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 6000);
    return fetch(path, {credentials: 'same-origin', cache: 'no-store', signal: controller.signal})
      .then(function (response) {
        if (!response.ok) { var error = new Error('连接暂未完成'); error.noRetry = response.status < 500; throw error; }
        return response.json();
      }).finally(function () { clearTimeout(timer); });
  }
  boot.startedAt = Date.now();
  if (!boot.playersClaimed && /^\/(chat|accounts)\/?$/.test(location.pathname)) {
    boot.players = boot.players || read('/api/v1/demo/players');
    boot.players.catch(function () {});
  }
})();
