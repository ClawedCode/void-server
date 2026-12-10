@ui @mud
Feature: MUD library
  As a game master
  I want to manage library content
  So that dungeons can draw on my own items

  Scenario: Create, edit and delete a library item
    Given I am on the MUD items library
    When I create a MUD item "Test Lantern"
    Then the MUD library list should show "Test Lantern"
    When I rename the MUD item "Test Lantern" to "Test Lantern Mk2"
    Then the MUD library list should show "Test Lantern Mk2"
    When I delete the MUD item "Test Lantern Mk2"
    Then the MUD library list should not show "Test Lantern Mk2"
